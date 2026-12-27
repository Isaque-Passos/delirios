import crypto from "node:crypto";
import QRCode from "qrcode";
import { PaymentAttemptStatus, PaymentProvider } from "@prisma/client";
import { getEnv } from "@/lib/env";

export class PixGatewayAmbiguousError extends Error {
  readonly ambiguous = true;
  constructor(message: string) {
    super(message);
    this.name = "PixGatewayAmbiguousError";
  }
}

/** O provedor não conhece este pagamento (ex.: o ID fictício do botão "Simular" do painel). */
export class PixPaymentNotFoundError extends Error {
  constructor(providerPaymentId: string) {
    super(`Pagamento ${providerPaymentId} não encontrado no Mercado Pago.`);
    this.name = "PixPaymentNotFoundError";
  }
}

export interface CreatePixPaymentInput {
  orderId: string;
  orderCode: string;
  amountCents: number;
  description: string;
  payerName: string;
  payerEmail: string;
  payerDocument?: string | null;
  expiresAt: Date;
  idempotencyKey: string;
  notificationUrl?: string;
}

export interface CreatePixPaymentResult {
  provider: PaymentProvider;
  providerPaymentId: string;
  receivingAccountId: string | null;
  status: PaymentAttemptStatus;
  rawStatusDetail: string | null;
  pixQrCode: string;
  pixQrCodeBase64: string;
  pixTicketUrl: string | null;
  expiresAt: Date;
}

export interface FetchedPixPayment {
  provider: PaymentProvider;
  providerPaymentId: string;
  receivingAccountId: string | null;
  externalReference: string | null;
  currency: string;
  amountCents: number;
  status: PaymentAttemptStatus;
  rawStatusDetail: string | null;
}

export interface CreateRefundInput {
  providerPaymentId: string;
  amountCents: number;
  idempotencyKey: string;
}

export interface CreateRefundResult {
  providerRefundId: string;
  status: "PENDING" | "PROCESSING" | "APPROVED" | "FAILED";
  rawResponse: Record<string, unknown>;
}

export interface FetchRefundInput {
  providerPaymentId: string;
  providerRefundId: string;
}

/** Converte o status de reembolso do Mercado Pago para o status interno. */
export function mapMercadoPagoRefundStatus(mpStatus: unknown): CreateRefundResult["status"] {
  const status = String(mpStatus ?? "in_process").toLowerCase();
  if (status === "approved") return "APPROVED";
  if (status === "rejected" || status === "cancelled" || status === "canceled") return "FAILED";
  return "PROCESSING";
}

export interface WebhookSignatureCheckInput {
  xSignature: string | null;
  xRequestId: string | null;
  dataId: string | null;
  secret: string;
}

/**
 * Validação oficial da assinatura HMAC-SHA256 dos webhooks do Mercado Pago.
 * Formato do manifesto: id:<data.id.toLowerCase()>;request-id:<x-request-id>;ts:<ts>;
 */
export function verifyMercadoPagoSignature(input: WebhookSignatureCheckInput): boolean {
  if (!input.secret || !input.xSignature || !input.xRequestId || !input.dataId) {
    return false;
  }

  let ts: string | null = null;
  let v1: string | null = null;

  for (const part of input.xSignature.split(",")) {
    const [rawKey, ...rest] = part.trim().split("=");
    const value = rest.join("=").trim();
    if (rawKey === "ts") ts = value;
    if (rawKey === "v1") v1 = value;
  }

  if (!ts || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) {
    return false;
  }

  const manifest = `id:${input.dataId.toLowerCase()};request-id:${input.xRequestId};ts:${ts};`;
  const expectedHex = crypto
    .createHmac("sha256", input.secret)
    .update(manifest)
    .digest("hex");

  const expectedBuf = Buffer.from(expectedHex, "hex");
  const receivedBuf = Buffer.from(v1.toLowerCase(), "hex");
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function buildMercadoPagoSignatureHeader(params: {
  dataId: string;
  requestId: string;
  ts: string;
  secret: string;
}): string {
  const manifest = `id:${params.dataId.toLowerCase()};request-id:${params.requestId};ts:${params.ts};`;
  const v1 = crypto.createHmac("sha256", params.secret).update(manifest).digest("hex");
  return `ts=${params.ts},v1=${v1}`;
}

export function mapMercadoPagoStatus(mpStatus: string): PaymentAttemptStatus {
  switch (mpStatus.toLowerCase()) {
    case "approved":
      return PaymentAttemptStatus.APPROVED;
    case "rejected":
      return PaymentAttemptStatus.REJECTED;
    case "cancelled":
    case "canceled":
      return PaymentAttemptStatus.CANCELLED;
    case "expired":
      return PaymentAttemptStatus.EXPIRED;
    case "pending":
    case "in_process":
    case "authorized":
      return PaymentAttemptStatus.PENDING;
    default:
      return PaymentAttemptStatus.ERROR;
  }
}

export interface PixPaymentGateway {
  readonly provider: PaymentProvider;
  createPixPayment(input: CreatePixPaymentInput): Promise<CreatePixPaymentResult>;
  findPaymentByExternalReference?(orderId: string): Promise<CreatePixPaymentResult | null>;
  fetchPayment(providerPaymentId: string): Promise<FetchedPixPayment>;
  /** Cancela uma cobrança ainda não paga, para o QR Code não ser pago depois que a reserva venceu. */
  cancelPayment?(providerPaymentId: string): Promise<void>;
  createRefund(input: CreateRefundInput): Promise<CreateRefundResult>;
  /** Consulta um reembolso já criado (usado para concluir reembolsos "em processamento"). */
  fetchRefund?(input: FetchRefundInput): Promise<CreateRefundResult>;
}

interface MpPaymentPayload {
  id: number | string;
  status: string;
  status_detail?: string;
  collector_id?: number | string;
  date_of_expiration?: string;
  point_of_interaction?: {
    transaction_data?: {
      qr_code?: string;
      qr_code_base64?: string;
      ticket_url?: string;
    };
  };
}

export class MercadoPagoPixGateway implements PixPaymentGateway {
  readonly provider = PaymentProvider.MERCADO_PAGO;
  private readonly accessToken: string;

  constructor(accessToken: string) {
    if (!accessToken) {
      throw new Error("MP_ACCESS_TOKEN não configurado.");
    }
    this.accessToken = accessToken;
  }

  private async toCreateResult(data: MpPaymentPayload, fallbackExpiresAt: Date): Promise<CreatePixPaymentResult> {
    const txData = data.point_of_interaction?.transaction_data;
    if (!txData?.qr_code) {
      throw new Error("Mercado Pago não retornou código Pix (qr_code).");
    }

    const qrBase64 =
      txData.qr_code_base64 ??
      (await QRCode.toDataURL(txData.qr_code, { width: 280, margin: 1 })).replace(
        /^data:image\/png;base64,/,
        ""
      );

    return {
      provider: this.provider,
      providerPaymentId: String(data.id),
      receivingAccountId: data.collector_id ? String(data.collector_id) : null,
      status: mapMercadoPagoStatus(data.status),
      rawStatusDetail: data.status_detail ?? null,
      pixQrCode: txData.qr_code,
      pixQrCodeBase64: qrBase64,
      pixTicketUrl: txData.ticket_url ?? null,
      expiresAt: data.date_of_expiration ? new Date(data.date_of_expiration) : fallbackExpiresAt,
    };
  }

  async findPaymentByExternalReference(orderId: string): Promise<CreatePixPaymentResult | null> {
    try {
      const response = await fetch(
        `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(orderId)}&sort=date_created&criteria=desc&limit=5`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${this.accessToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!response.ok) return null;
      const body = (await response.json()) as { results?: MpPaymentPayload[] };
      const candidate = (body.results ?? []).find((p) => {
        const st = mapMercadoPagoStatus(p.status);
        return (
          (st === PaymentAttemptStatus.PENDING || st === PaymentAttemptStatus.APPROVED) &&
          Boolean(p.point_of_interaction?.transaction_data?.qr_code)
        );
      });
      if (!candidate) return null;
      return this.toCreateResult(candidate, new Date(Date.now() + 15 * 60_000));
    } catch {
      return null;
    }
  }

  async createPixPayment(input: CreatePixPaymentInput): Promise<CreatePixPaymentResult> {
    const nameParts = input.payerName.trim().split(/\s+/);
    const firstName = nameParts[0] || "Comprador";
    const lastName = nameParts.slice(1).join(" ") || "Delírio";

    const body: Record<string, unknown> = {
      transaction_amount: Number((input.amountCents / 100).toFixed(2)),
      description: input.description.slice(0, 120),
      payment_method_id: "pix",
      external_reference: input.orderId,
      date_of_expiration: input.expiresAt.toISOString(),
      payer: {
        email: input.payerEmail,
        first_name: firstName,
        last_name: lastName,
        ...(input.payerDocument
          ? {
              identification: {
                type: input.payerDocument.replace(/\D/g, "").length > 11 ? "CNPJ" : "CPF",
                number: input.payerDocument.replace(/\D/g, ""),
              },
            }
          : {}),
      },
    };

    if (input.notificationUrl && input.notificationUrl.startsWith("https://")) {
      body.notification_url = input.notificationUrl;
    }

    let response: Response;
    try {
      response = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": input.idempotencyKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Timeout/falha de rede";
      throw new PixGatewayAmbiguousError(`Timeout ou falha de rede ao criar Pix no Mercado Pago: ${msg}`);
    }

    if (response.status >= 500 || response.status === 429) {
      const errorText = await response.text().catch(() => "");
      throw new PixGatewayAmbiguousError(
        `Mercado Pago indisponível (${response.status}): ${errorText.slice(0, 200)}`
      );
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Mercado Pago erro ${response.status}: ${errorText.slice(0, 240)}`);
    }

    const data = (await response.json()) as MpPaymentPayload;
    return this.toCreateResult(data, input.expiresAt);
  }

  async fetchPayment(providerPaymentId: string): Promise<FetchedPixPayment> {
    const response = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(providerPaymentId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (response.status === 404) {
      throw new PixPaymentNotFoundError(providerPaymentId);
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Erro ao consultar pagamento MP ${response.status}: ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      id: number | string;
      status: string;
      status_detail?: string;
      transaction_amount: number;
      currency_id?: string;
      external_reference?: string;
      collector_id?: number | string;
    };

    return {
      provider: this.provider,
      providerPaymentId: String(data.id),
      receivingAccountId: data.collector_id ? String(data.collector_id) : null,
      externalReference: data.external_reference ?? null,
      currency: data.currency_id ?? "BRL",
      amountCents: Math.round(Number(data.transaction_amount) * 100),
      status: mapMercadoPagoStatus(data.status),
      rawStatusDetail: data.status_detail ?? null,
    };
  }

  async cancelPayment(providerPaymentId: string): Promise<void> {
    const response = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(providerPaymentId)}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "cancelled" }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Erro ao cancelar pagamento MP ${response.status}: ${errorText.slice(0, 200)}`);
    }
  }

  async createRefund(input: CreateRefundInput): Promise<CreateRefundResult> {
    const response = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(input.providerPaymentId)}/refunds`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": input.idempotencyKey,
          "X-Render-In-Process-Refunds": "true",
        },
        body: JSON.stringify({
          amount: Number((input.amountCents / 100).toFixed(2)),
        }),
        signal: AbortSignal.timeout(12000),
      }
    );

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text.slice(0, 250) };
    }

    if (!response.ok) {
      throw new Error(`Mercado Pago reembolso erro ${response.status}: ${text.slice(0, 240)}`);
    }

    return {
      providerRefundId: String(parsed.id ?? input.idempotencyKey),
      status: mapMercadoPagoRefundStatus(parsed.status),
      rawResponse: parsed,
    };
  }

  async fetchRefund(input: FetchRefundInput): Promise<CreateRefundResult> {
    const response = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(input.providerPaymentId)}/refunds/${encodeURIComponent(input.providerRefundId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "X-Render-In-Process-Refunds": "true",
        },
        signal: AbortSignal.timeout(12000),
      }
    );

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Mercado Pago consulta de reembolso erro ${response.status}: ${text.slice(0, 240)}`);
    }

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text.slice(0, 250) };
    }

    return {
      providerRefundId: String(parsed.id ?? input.providerRefundId),
      status: mapMercadoPagoRefundStatus(parsed.status),
      rawResponse: parsed,
    };
  }
}

/**
 * Adaptador exclusivo de homologação/testes para quando ainda não existe conta recebedora real.
 * Nunca processa dinheiro real nem é permitido em produção com vendas ativas.
 */
export class HomologationMockPixGateway implements PixPaymentGateway {
  readonly provider = PaymentProvider.HOMOLOGATION_MOCK;
  private readonly simulatedPayments = new Map<string, FetchedPixPayment>();
  private readonly createdByIdempotencyKey = new Map<string, CreatePixPaymentResult>();
  private readonly createdByOrderId = new Map<string, CreatePixPaymentResult>();

  setSimulatedPayment(payment: FetchedPixPayment) {
    this.simulatedPayments.set(payment.providerPaymentId, payment);
  }

  async findPaymentByExternalReference(orderId: string): Promise<CreatePixPaymentResult | null> {
    return this.createdByOrderId.get(orderId) ?? null;
  }

  async createPixPayment(input: CreatePixPaymentInput): Promise<CreatePixPaymentResult> {
    const existing = this.createdByIdempotencyKey.get(input.idempotencyKey);
    if (existing) {
      return existing;
    }

    const providerPaymentId = `HOMOLOG-${crypto.createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 14).toUpperCase()}`;
    const amountStr = (input.amountCents / 100).toFixed(2);
    const pixQrCode = `00020126580014BR.GOV.BCB.PIX0136HOMOLOGACAO.DELIRIO.TESTE.${input.orderCode}520400005303986540${amountStr.length}${amountStr}5802BR5916ATLETICA DELIRIO6005ARAXA62070503***6304HOMO`;
    const dataUrl = await QRCode.toDataURL(pixQrCode, {
      width: 280,
      margin: 1,
      color: { dark: "#100E0F", light: "#F2EEE5" },
    });
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, "");

    const created: CreatePixPaymentResult = {
      provider: this.provider,
      providerPaymentId,
      receivingAccountId: "HOMOLOG_ACCOUNT",
      status: PaymentAttemptStatus.PENDING,
      rawStatusDetail: "pending_waiting_homologation_simulation",
      pixQrCode,
      pixQrCodeBase64: base64,
      pixTicketUrl: null,
      expiresAt: input.expiresAt,
    };

    this.createdByIdempotencyKey.set(input.idempotencyKey, created);
    this.createdByOrderId.set(input.orderId, created);

    this.simulatedPayments.set(providerPaymentId, {
      provider: this.provider,
      providerPaymentId,
      receivingAccountId: "HOMOLOG_ACCOUNT",
      externalReference: input.orderId,
      currency: "BRL",
      amountCents: input.amountCents,
      status: PaymentAttemptStatus.PENDING,
      rawStatusDetail: "pending_waiting_homologation_simulation",
    });

    return created;
  }

  async fetchPayment(providerPaymentId: string): Promise<FetchedPixPayment> {
    const existing = this.simulatedPayments.get(providerPaymentId);
    if (existing) return existing;
    throw new Error(`Pagamento de homologação não encontrado no adaptador: ${providerPaymentId}`);
  }

  async createRefund(input: CreateRefundInput): Promise<CreateRefundResult> {
    return {
      providerRefundId: `HOMOLOG-REF-${crypto.createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 12).toUpperCase()}`,
      status: "APPROVED",
      rawResponse: {
        mode: "HOMOLOGATION_MOCK",
        providerPaymentId: input.providerPaymentId,
        amountCents: input.amountCents,
      },
    };
  }

  async fetchRefund(input: FetchRefundInput): Promise<CreateRefundResult> {
    return {
      providerRefundId: input.providerRefundId,
      status: "APPROVED",
      rawResponse: { mode: "HOMOLOGATION_MOCK", providerPaymentId: input.providerPaymentId },
    };
  }
}

const globalForGateway = globalThis as unknown as {
  __homologPixGateway?: HomologationMockPixGateway;
  __customPixGatewayForTests?: PixPaymentGateway | null;
};

export function getHomologationGatewayInstance(): HomologationMockPixGateway {
  if (!globalForGateway.__homologPixGateway) {
    globalForGateway.__homologPixGateway = new HomologationMockPixGateway();
  }
  return globalForGateway.__homologPixGateway;
}

export function setCustomPixGatewayForTests(gateway: PixPaymentGateway | null) {
  globalForGateway.__customPixGatewayForTests = gateway;
}

export function resolvePixPaymentGateway(): PixPaymentGateway {
  if (globalForGateway.__customPixGatewayForTests) {
    return globalForGateway.__customPixGatewayForTests;
  }

  const env = getEnv();
  if (env.paymentMode === "mercadopago") {
    return new MercadoPagoPixGateway(env.mpAccessToken);
  }

  if (env.isProduction && env.salesEnabledEnv) {
    throw new Error("Adaptador de homologação não pode ser usado com vendas ativas em produção.");
  }

  return getHomologationGatewayInstance();
}
