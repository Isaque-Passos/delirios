import crypto from "node:crypto";
import QRCode from "qrcode";
import { PaymentAttemptStatus, PaymentProvider } from "@prisma/client";
import { getEnv } from "@/lib/env";

export class PixGatewayAmbiguousError extends Error {
  readonly ambiguous = true;
  /** Order que chegou a ser criada no provedor, para a próxima tentativa retomá-la. */
  readonly providerOrderId: string | null;
  constructor(message: string, providerOrderId: string | null = null) {
    super(message);
    this.name = "PixGatewayAmbiguousError";
    this.providerOrderId = providerOrderId;
  }
}

/** Falha em que não dá para saber se o provedor executou a operação. */
export function isAmbiguousGatewayFailure(err: unknown): boolean {
  if (err instanceof PixGatewayAmbiguousError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  return /timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|50[0-4]/i.test(
    err.message
  );
}

/** O provedor recusou a cobrança de vez: a próxima tentativa precisa de uma cobrança nova. */
export class PixPaymentRejectedError extends Error {
  readonly providerOrderId: string | null;
  constructor(message: string, providerOrderId: string | null = null) {
    super(message);
    this.name = "PixPaymentRejectedError";
    this.providerOrderId = providerOrderId;
  }
}

/** O provedor não conhece este pagamento (ex.: o ID fictício do botão "Simular" do painel). */
export class PixPaymentNotFoundError extends Error {
  constructor(providerId: string) {
    super(`${providerId} não encontrado no Mercado Pago.`);
    this.name = "PixPaymentNotFoundError";
  }
}

/**
 * Identificadores de uma cobrança no provedor. Nenhum deles é o pedido do site.
 * `providerOrderId` é a order do Mercado Pago (ORD...) e `providerPaymentId` a transação dentro
 * dela (PAY...). O simulador e as cobranças antigas da API de Payments só têm a transação.
 */
export interface PixPaymentRef {
  providerOrderId?: string | null;
  providerPaymentId: string | null;
}

export interface CreatePixPaymentInput {
  /** Pedido do site; vai ao provedor como external_reference. */
  orderId: string;
  orderCode: string;
  amountCents: number;
  description: string;
  payerName: string;
  payerEmail: string;
  payerDocument?: string | null;
  /** Fim da reserva no site. */
  expiresAt: Date;
  /** Duração da reserva. Precisa ser igual em toda repetição com a mesma chave idempotente. */
  validForMinutes: number;
  idempotencyKey: string;
}

export interface CreatePixPaymentResult {
  provider: PaymentProvider;
  providerOrderId?: string | null;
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
  providerOrderId?: string | null;
  providerPaymentId: string;
  receivingAccountId: string | null;
  externalReference: string | null;
  currency: string;
  amountCents: number;
  /** Valor da transação, quando separado do total da order. */
  transactionAmountCents?: number | null;
  /** Quanto foi pago de fato, quando o provedor informa. */
  paidAmountCents?: number | null;
  status: PaymentAttemptStatus;
  rawStatusDetail: string | null;
}

export interface CreateRefundInput extends PixPaymentRef {
  amountCents: number;
  /** true quando devolve só parte do valor da cobrança. */
  partial?: boolean;
  idempotencyKey: string;
}

export interface CreateRefundResult {
  providerRefundId: string;
  status: "PENDING" | "PROCESSING" | "APPROVED" | "FAILED";
  rawResponse: Record<string, unknown>;
}

export interface FetchRefundInput extends PixPaymentRef {
  providerRefundId: string;
}

export interface WebhookSignatureCheckInput {
  xSignature: string | null;
  xRequestId: string | null;
  dataId: string | null;
  secret: string;
}

/**
 * Validação oficial da assinatura HMAC-SHA256 dos webhooks do Mercado Pago.
 * Formato do manifesto: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
 * O ID da order tem letras maiúsculas. A documentação manda assinar em minúsculas e o SDK oficial usa
 * o ID como veio, então as duas formas valem; ambas exigem a chave secreta.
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

  const receivedBuf = Buffer.from(v1.toLowerCase(), "hex");
  return [input.dataId.toLowerCase(), input.dataId].some((id) =>
    crypto.timingSafeEqual(signManifest(id, input.xRequestId!, ts, input.secret), receivedBuf)
  );
}

function signManifest(dataId: string, requestId: string, ts: string, secret: string): Buffer {
  return crypto
    .createHmac("sha256", secret)
    .update(`id:${dataId};request-id:${requestId};ts:${ts};`)
    .digest();
}

export function buildMercadoPagoSignatureHeader(params: {
  dataId: string;
  requestId: string;
  ts: string;
  secret: string;
  /** Assina o ID como veio, igual ao SDK oficial, em vez de minúsculas. */
  keepCase?: boolean;
}): string {
  const id = params.keepCase ? params.dataId : params.dataId.toLowerCase();
  return `ts=${params.ts},v1=${signManifest(id, params.requestId, params.ts, params.secret).toString("hex")}`;
}

export interface PixPaymentGateway {
  readonly provider: PaymentProvider;
  createPixPayment(input: CreatePixPaymentInput): Promise<CreatePixPaymentResult>;
  findPaymentByExternalReference?(orderId: string): Promise<CreatePixPaymentResult | null>;
  /** Retoma uma cobrança que já existe no provedor, mas cujo QR Code ainda não foi salvo. */
  resumePixPayment?(providerOrderId: string): Promise<CreatePixPaymentResult>;
  fetchPayment(ref: PixPaymentRef): Promise<FetchedPixPayment>;
  /** Cancela uma cobrança ainda não paga, para o QR Code não ser pago depois que a reserva venceu. */
  cancelPayment?(ref: PixPaymentRef): Promise<void>;
  createRefund(input: CreateRefundInput): Promise<CreateRefundResult>;
  /** Consulta um reembolso já criado (usado para concluir reembolsos "em processamento"). */
  fetchRefund?(input: FetchRefundInput): Promise<CreateRefundResult>;
}

interface MpOrderPayment {
  id?: string;
  amount?: string | number;
  paid_amount?: string | number;
  status?: string;
  status_detail?: string;
  date_of_expiration?: string;
  payment_method?: { qr_code?: string; qr_code_base64?: string; ticket_url?: string };
}

interface MpOrderRefund {
  id?: string;
  transaction_id?: string;
  amount?: string | number;
  status?: string;
}

interface MpOrder {
  id: string;
  user_id?: number | string;
  external_reference?: string;
  country_code?: string;
  total_amount?: string | number;
  total_paid_amount?: string | number;
  status?: string;
  status_detail?: string;
  transactions?: { payments?: MpOrderPayment[]; refunds?: MpOrderRefund[] };
}

type MpOrderStatus = Pick<MpOrder, "status" | "status_detail" | "transactions">;

/**
 * Converte o status da order e da transação para o status interno. A aprovação exige os dois
 * concluídos e creditados; qualquer combinação desconhecida vira ERROR, que nunca libera pedido.
 */
export function mapMercadoPagoOrderStatus(order: MpOrderStatus): PaymentAttemptStatus {
  const payment = order.transactions?.payments?.[0];
  const details = [order.status_detail, payment?.status_detail];

  switch (order.status) {
    case "processed":
      if (details.includes("partially_refunded")) return PaymentAttemptStatus.ERROR;
      if (payment?.status !== "processed") return PaymentAttemptStatus.PENDING;
      return details.includes("accredited") ? PaymentAttemptStatus.APPROVED : PaymentAttemptStatus.ERROR;
    case "created":
    case "processing":
    case "action_required":
      if (payment?.status === "expired" || payment?.status_detail === "expired") return PaymentAttemptStatus.EXPIRED;
      if (payment?.status === "failed") return PaymentAttemptStatus.REJECTED;
      if (payment?.status === "canceled") return PaymentAttemptStatus.CANCELLED;
      return PaymentAttemptStatus.PENDING;
    case "expired":
      return PaymentAttemptStatus.EXPIRED;
    case "failed":
      return details.includes("expired") ? PaymentAttemptStatus.EXPIRED : PaymentAttemptStatus.REJECTED;
    case "canceled":
      return details.includes("expired") ? PaymentAttemptStatus.EXPIRED : PaymentAttemptStatus.CANCELLED;
    default:
      return PaymentAttemptStatus.ERROR;
  }
}

/** Converte o status de reembolso do Mercado Pago para o status interno. */
export function mapMercadoPagoRefundStatus(status: string | undefined): CreateRefundResult["status"] {
  if (status === "processed" || status === "refunded") return "APPROVED";
  if (status === "failed" || status === "canceled" || status === "rejected") return "FAILED";
  return "PROCESSING";
}

const MP_API = "https://api.mercadopago.com";
/** Menor vencimento aceito pelo Mercado Pago para Pix. */
const MP_MIN_PIX_MINUTES = 30;
const QR_POLL_ATTEMPTS = 4;
const QR_POLL_INTERVAL_MS = 600;

const toMpAmount = (cents: number) => (cents / 100).toFixed(2);
const toCents = (amount: string | number | undefined) =>
  amount === undefined ? null : Math.round(Number(amount) * 100);

interface MpResponse {
  status: number;
  ok: boolean;
  data: Record<string, unknown>;
  /** Resumo do erro para log e painel: só os códigos, porque a mensagem pode citar dados do comprador. */
  error: string;
  /** O provedor pode ou não ter executado; repetir com a mesma chave é seguro. */
  isTemporary: boolean;
  hasErrorCode: (...codes: string[]) => boolean;
}

/** Pix pela API de Orders do Mercado Pago (Checkout Transparente). */
export class MercadoPagoOrdersGateway implements PixPaymentGateway {
  readonly provider = PaymentProvider.MERCADO_PAGO;
  private readonly accessToken: string;
  private accountId: Promise<string | null> | null = null;

  constructor(accessToken: string) {
    if (!accessToken) {
      throw new Error("MP_ACCESS_TOKEN não configurado.");
    }
    this.accessToken = accessToken;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    options: { idempotencyKey?: string; body?: unknown; timeoutMs?: number } = {}
  ): Promise<MpResponse> {
    const response = await fetch(`${MP_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.idempotencyKey ? { "X-Idempotency-Key": options.idempotencyKey } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      cache: "no-store",
    });
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Corpo vazio ou que não é JSON
    }
    const errors = Array.isArray(data.errors) ? (data.errors as Array<{ code?: unknown }>) : [];
    const errorCodes = [...errors.map((e) => e?.code), data.error, data.code].filter(
      (code): code is string => typeof code === "string"
    );
    return {
      status: response.status,
      ok: response.ok,
      data,
      error: `Mercado Pago erro ${response.status}: ${errorCodes.join(", ").slice(0, 200) || "sem código"}`,
      isTemporary: response.status >= 500 || [423, 425, 429].includes(response.status),
      hasErrorCode: (...codes) => codes.some((code) => errorCodes.includes(code)),
    };
  }

  private async getOrder(providerOrderId: string): Promise<MpOrder> {
    const response = await this.request("GET", `/v1/orders/${encodeURIComponent(providerOrderId)}`);
    if (response.status === 404) throw new PixPaymentNotFoundError(`Order ${providerOrderId}`);
    if (!response.ok) throw new Error(response.error);
    return response.data as unknown as MpOrder;
  }

  /** Conta dona do token, para quando a order vem sem `user_id`. */
  private getAccountId(): Promise<string | null> {
    this.accountId ??= this.request("GET", "/users/me")
      .then((r) => (r.ok && r.data.id ? String(r.data.id) : null))
      .catch(() => null);
    return this.accountId;
  }

  private async receivingAccountOf(order: MpOrder): Promise<string | null> {
    return order.user_id ? String(order.user_id) : this.getAccountId();
  }

  /** A criação pode ser assíncrona: espera um pouco pelo QR Code antes de desistir. */
  private async toCreateResult(initial: MpOrder, fallbackExpiresAt: Date): Promise<CreatePixPaymentResult> {
    let order = initial;
    for (let attempt = 0; ; attempt += 1) {
      const status = mapMercadoPagoOrderStatus(order);
      const payment = order.transactions?.payments?.[0];
      const method = payment?.payment_method;

      if (status !== PaymentAttemptStatus.PENDING && status !== PaymentAttemptStatus.APPROVED) {
        throw new PixPaymentRejectedError(
          `Cobrança não aceita pelo Mercado Pago (${order.status}/${order.status_detail})`,
          order.id
        );
      }

      if (payment?.id && method?.qr_code) {
        const qrBase64 =
          method.qr_code_base64 ||
          (await QRCode.toDataURL(method.qr_code, { width: 280, margin: 1 })).replace(
            /^data:image\/png;base64,/,
            ""
          );
        return {
          provider: this.provider,
          providerOrderId: order.id,
          providerPaymentId: payment.id,
          receivingAccountId: await this.receivingAccountOf(order),
          status,
          rawStatusDetail: order.status_detail ?? null,
          pixQrCode: method.qr_code,
          pixQrCodeBase64: qrBase64,
          pixTicketUrl: method.ticket_url ?? null,
          expiresAt: payment.date_of_expiration ? new Date(payment.date_of_expiration) : fallbackExpiresAt,
        };
      }

      if (attempt === QR_POLL_ATTEMPTS) {
        throw new PixGatewayAmbiguousError("Mercado Pago ainda não devolveu o QR Code do Pix.", order.id);
      }
      await new Promise((resolve) => setTimeout(resolve, QR_POLL_INTERVAL_MS));
      order = await this.getOrder(order.id).catch((err: unknown) => {
        throw new PixGatewayAmbiguousError(
          `Falha ao buscar o QR Code do Pix: ${err instanceof Error ? err.message : err}`,
          initial.id
        );
      });
    }
  }

  async createPixPayment(input: CreatePixPaymentInput): Promise<CreatePixPaymentResult> {
    const [firstName = "Comprador", ...otherNames] = input.payerName.trim().split(/\s+/).filter(Boolean);
    const document = input.payerDocument?.replace(/\D/g, "");
    const amount = toMpAmount(input.amountCents);
    const minutes = Math.max(MP_MIN_PIX_MINUTES, Math.ceil(input.validForMinutes));

    // Tudo aqui precisa sair igual em uma repetição: mesma chave com corpo diferente é recusada (409)
    const body = {
      type: "online",
      processing_mode: "automatic",
      external_reference: input.orderId,
      total_amount: amount,
      description: input.description.slice(0, 120),
      payer: {
        email: input.payerEmail,
        first_name: firstName,
        last_name: otherNames.join(" ") || "Delírio",
        ...(document
          ? { identification: { type: document.length > 11 ? "CNPJ" : "CPF", number: document } }
          : {}),
      },
      transactions: {
        payments: [
          {
            amount,
            expiration_time: `PT${minutes}M`,
            payment_method: { id: "pix", type: "bank_transfer" },
          },
        ],
      },
    };

    let response: MpResponse;
    try {
      response = await this.request("POST", "/v1/orders", {
        idempotencyKey: input.idempotencyKey,
        body,
        timeoutMs: 12_000,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Timeout/falha de rede";
      throw new PixGatewayAmbiguousError(`Timeout ou falha de rede ao criar Pix no Mercado Pago: ${msg}`);
    }

    if (response.isTemporary) throw new PixGatewayAmbiguousError(response.error);
    if (
      response.status === 402 ||
      response.hasErrorCode("idempotency_key_already_used", "idempotency_validation_failed")
    ) {
      const rejected = response.data.data as MpOrder | undefined;
      throw new PixPaymentRejectedError(response.error, rejected?.id ?? null);
    }
    if (!response.ok) throw new Error(response.error);

    return this.toCreateResult(
      response.data as unknown as MpOrder,
      new Date(Date.now() + minutes * 60_000)
    );
  }

  async resumePixPayment(providerOrderId: string): Promise<CreatePixPaymentResult> {
    const order = await this.getOrder(providerOrderId);
    return this.toCreateResult(order, new Date(Date.now() + MP_MIN_PIX_MINUTES * 60_000));
  }

  async findPaymentByExternalReference(orderId: string): Promise<CreatePixPaymentResult | null> {
    const day = 86_400_000;
    const query = new URLSearchParams({
      external_reference: orderId,
      begin_date: new Date(Date.now() - 2 * day).toISOString(),
      end_date: new Date(Date.now() + day).toISOString(),
    });
    // O SDK oficial busca em /v1/orders e o guia de migração cita /v1/orders/search
    for (const path of ["/v1/orders", "/v1/orders/search"]) {
      const response = await this.request("GET", `${path}?${query}`, { timeoutMs: 8000 }).catch(() => null);
      if (!response?.ok) continue;
      const found = (Array.isArray(response.data.data) ? (response.data.data as MpOrder[]) : []).find((order) => {
        const status = mapMercadoPagoOrderStatus(order);
        return (
          order.external_reference === orderId &&
          (status === PaymentAttemptStatus.PENDING || status === PaymentAttemptStatus.APPROVED)
        );
      });
      return found ? this.resumePixPayment(found.id) : null;
    }
    // Sem busca, a criação repetida com a mesma chave idempotente devolve a mesma order
    return null;
  }

  async fetchPayment(ref: PixPaymentRef): Promise<FetchedPixPayment> {
    const order = await this.getOrder(requireOrderId(ref));
    const payment = order.transactions?.payments?.[0];
    const isBrazil = !order.country_code || ["BRA", "BR"].includes(order.country_code);
    return {
      provider: this.provider,
      providerOrderId: order.id,
      providerPaymentId: payment?.id ?? "",
      receivingAccountId: await this.receivingAccountOf(order),
      externalReference: order.external_reference ?? null,
      // A order não informa a moeda, só o país da conta
      currency: isBrazil ? "BRL" : `país ${order.country_code}`,
      amountCents: toCents(order.total_amount) ?? 0,
      transactionAmountCents: toCents(payment?.amount),
      paidAmountCents: toCents(payment?.paid_amount ?? order.total_paid_amount),
      status: mapMercadoPagoOrderStatus(order),
      rawStatusDetail: [order.status, order.status_detail].filter(Boolean).join("/") || null,
    };
  }

  async cancelPayment(ref: PixPaymentRef): Promise<void> {
    const orderId = requireOrderId(ref);
    const response = await this.request("POST", `/v1/orders/${encodeURIComponent(orderId)}/cancel`, {
      idempotencyKey: `delirio-cancel-${orderId}`,
      timeoutMs: 5000,
    });
    if (!response.ok && !response.hasErrorCode("order_already_canceled")) {
      throw new Error(response.error);
    }
  }

  async createRefund(input: CreateRefundInput): Promise<CreateRefundResult> {
    const orderId = requireOrderId(input);
    const response = await this.request("POST", `/v1/orders/${encodeURIComponent(orderId)}/refund`, {
      idempotencyKey: input.idempotencyKey,
      // Sem corpo, o Mercado Pago devolve o valor total
      ...(input.partial
        ? { body: { transactions: [{ id: input.providerPaymentId, amount: toMpAmount(input.amountCents) }] } }
        : {}),
      timeoutMs: 12_000,
    });

    if (response.ok) {
      const order = response.data as unknown as MpOrder;
      const refund = order.transactions?.refunds?.at(-1);
      return toRefundResult(order, refund, refund?.id ?? input.idempotencyKey);
    }

    if (response.isTemporary) throw new PixGatewayAmbiguousError(response.error);

    // A devolução total já foi pedida antes e a resposta se perdeu: vale a que existe na order
    if (response.status === 409 && !input.partial) {
      const order = await this.getOrder(orderId);
      const refund = order.transactions?.refunds?.at(-1);
      if (order.status === "refunded" || (refund && mapMercadoPagoRefundStatus(refund.status) !== "FAILED")) {
        return toRefundResult(order, refund, refund?.id ?? input.idempotencyKey);
      }
    }
    throw new Error(response.error);
  }

  async fetchRefund(input: FetchRefundInput): Promise<CreateRefundResult> {
    const order = await this.getOrder(requireOrderId(input));
    const refund = order.transactions?.refunds?.find((r) => r.id === input.providerRefundId);
    return toRefundResult(order, refund, input.providerRefundId);
  }
}

function requireOrderId(ref: PixPaymentRef): string {
  if (!ref.providerOrderId) {
    throw new Error(
      "Cobrança criada pela API antiga do Mercado Pago, sem order. Consulte ou estorne direto no painel do Mercado Pago."
    );
  }
  return ref.providerOrderId;
}

function toRefundResult(
  order: MpOrder,
  refund: MpOrderRefund | undefined,
  providerRefundId: string
): CreateRefundResult {
  return {
    providerRefundId,
    status: order.status === "refunded" ? "APPROVED" : mapMercadoPagoRefundStatus(refund?.status),
    // Só o necessário para auditoria: a order completa traz dados pessoais do comprador
    rawResponse: {
      orderId: order.id,
      orderStatus: order.status ?? null,
      orderStatusDetail: order.status_detail ?? null,
      refund: refund ? { ...refund } : null,
    },
  };
}

/**
 * Simulador interno: não fala com o Mercado Pago, então não testa a API dele. Serve para quando ainda não existe conta recebedora real.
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

  async fetchPayment({ providerPaymentId }: PixPaymentRef): Promise<FetchedPixPayment> {
    const existing = this.simulatedPayments.get(providerPaymentId ?? "");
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
    if (!env.mpCredentialsMatchEnv) {
      throw new Error(
        `MP_CREDENTIALS não combina com o ambiente ${env.appEnv}: use credenciais de ${
          env.isProduction ? "produção" : "teste"
        } e defina MP_CREDENTIALS=${env.isProduction ? "production" : "test"}.`
      );
    }
    return new MercadoPagoOrdersGateway(env.mpAccessToken);
  }

  if (env.isProduction && env.salesEnabledEnv) {
    throw new Error("Adaptador de homologação não pode ser usado com vendas ativas em produção.");
  }

  return getHomologationGatewayInstance();
}
