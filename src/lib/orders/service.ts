import {
  DeliveryStatus,
  EventStatus,
  InventoryMovementType,
  OrderStatus,
  OrderType,
  ProductStatus,
  ReservationStatus,
  UserRole,
} from "@prisma/client";
import {
  lockEventRow,
  lockProductVariantRows,
  lockTicketLotRows,
  lockUserRow,
  prisma,
  type DbTx,
} from "@/lib/db/prisma";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  normalizeEmail,
} from "@/lib/auth/session";
import { generateUniqueReadableCode } from "@/lib/codes";
import { isAraxaDeliveryAddress } from "@/lib/format";
import { getOperationalGuards } from "@/lib/settings/settings";
import {
  createOrReusePixPaymentForOrder,
  releaseExpiredReservations,
} from "@/lib/payments/service";
import { recordAuditLog } from "@/lib/audit/audit";

export class OrderDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * O pedido e a reserva já foram gravados, mas a cobrança Pix não pôde ser gerada agora.
 * Carrega o ID do pedido e o token de acesso para que a rota ainda entregue ao comprador
 * o acesso ao pedido (onde ele pode tentar gerar o Pix de novo).
 */
export class OrderPaymentSetupError extends OrderDomainError {
  readonly orderId: string;
  readonly rawBuyerAccessToken: string;
  constructor(cause: unknown, orderId: string, rawBuyerAccessToken: string) {
    const message = cause instanceof Error ? cause.message : "Não foi possível gerar o Pix agora.";
    const status =
      cause && typeof cause === "object" && "status" in cause && typeof cause.status === "number"
        ? cause.status
        : 502;
    super(message, status);
    this.orderId = orderId;
    this.rawBuyerAccessToken = rawBuyerAccessToken;
  }
}

async function createPixOrKeepOrderAccess(orderId: string, rawBuyerAccessToken: string) {
  try {
    return await createOrReusePixPaymentForOrder(orderId);
  } catch (err) {
    throw new OrderPaymentSetupError(err, orderId, rawBuyerAccessToken);
  }
}

export interface TicketOrderItemInput {
  ticketLotId: string;
  quantity: number;
}

export interface ProductOrderItemInput {
  variantId: string;
  quantity: number;
}

export interface CreateTicketOrderInput {
  authenticatedUserId?: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerPhone?: string | null;
  eventId: string;
  items: TicketOrderItemInput[];
}

export interface CreateProductOrderInput {
  authenticatedUserId?: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  items: ProductOrderItemInput[];
  delivery: {
    recipientName: string;
    recipientPhone: string;
    street: string;
    number: string;
    complement?: string | null;
    neighborhood: string;
    city: string;
    state: string;
    zipCode: string;
    notes?: string | null;
  };
}

async function resolveOrderBuyerUserTx(
  tx: DbTx,
  input: {
    authenticatedUserId?: string | null;
    buyerName: string;
    buyerEmail: string;
    buyerPhone?: string | null;
  }
) {
  if (input.authenticatedUserId) {
    await lockUserRow(tx, input.authenticatedUserId);
    const authUser = await tx.user.findUnique({ where: { id: input.authenticatedUserId } });
    if (authUser && authUser.active) {
      return authUser;
    }
    throw new OrderDomainError("Sua conta não está ativa. Entre novamente para comprar.", 401);
  }

  const email = normalizeEmail(input.buyerEmail);
  let user = await tx.user.findUnique({ where: { email } });
  if (user) {
    await lockUserRow(tx, user.id);
    user = await tx.user.findUnique({ where: { id: user.id } });
    if (!user || !user.active || user.email !== email) {
      throw new OrderDomainError("Não é possível comprar com esta conta.", 409);
    }
  }
  if (!user) {
    user = await tx.user.create({
      data: {
        name: input.buyerName.trim(),
        email,
        phone: input.buyerPhone?.trim() || null,
        role: UserRole.BUYER,
      },
    });
  }
  return user;
}

/** Limites anti-açambarcamento: impedem que um único pedido segure todo o estoque. */
export const MAX_ORDER_LINES = 20;
export const MAX_PRODUCT_UNITS_PER_VARIANT = 10;
export const MAX_PRODUCT_UNITS_PER_ORDER = 20;
export const MAX_OPEN_ORDERS_PER_BUYER = 3;

function assertProductOrderLimits(items: Array<{ id: string; quantity: number }>) {
  if (items.length > MAX_ORDER_LINES) {
    throw new OrderDomainError(`Máximo de ${MAX_ORDER_LINES} itens diferentes por pedido.`, 400);
  }
  for (const item of items) {
    if (item.quantity > MAX_PRODUCT_UNITS_PER_VARIANT) {
      throw new OrderDomainError(
        `Máximo de ${MAX_PRODUCT_UNITS_PER_VARIANT} unidades de cada produto por pedido.`,
        400
      );
    }
  }
  const total = items.reduce((sum, i) => sum + i.quantity, 0);
  if (total > MAX_PRODUCT_UNITS_PER_ORDER) {
    throw new OrderDomainError(`Máximo de ${MAX_PRODUCT_UNITS_PER_ORDER} unidades por pedido.`, 400);
  }
}

/** Impede que o mesmo comprador acumule muitas reservas abertas ao mesmo tempo. */
async function assertBuyerOpenOrdersLimit(tx: DbTx, buyerEmail: string, authenticatedUserId?: string | null) {
  const email = normalizeEmail(buyerEmail);
  const openOrders = await tx.order.count({
    where: {
      status: OrderStatus.PENDING_PAYMENT,
      reservationExpiresAt: { gt: new Date() },
      OR: [
        { buyerEmailSnapshot: email },
        ...(authenticatedUserId ? [{ userId: authenticatedUserId }] : []),
      ],
    },
  });
  if (openOrders >= MAX_OPEN_ORDERS_PER_BUYER) {
    throw new OrderDomainError(
      "Você já tem pedidos aguardando pagamento. Pague ou aguarde a expiração antes de criar outro.",
      429
    );
  }
}

function mergeQuantities<T extends { quantity: number }>(
  items: T[],
  keyFn: (item: T) => string
): Array<{ id: string; quantity: number }> {
  const map = new Map<string, number>();
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 20) {
      throw new OrderDomainError("Quantidade inválida no carrinho.", 400);
    }
    const id = keyFn(item);
    map.set(id, (map.get(id) ?? 0) + item.quantity);
  }
  if (map.size === 0) {
    throw new OrderDomainError("Selecione ao menos um item.", 400);
  }
  return [...map.entries()].map(([id, quantity]) => ({ id, quantity }));
}

export async function createTicketOrder(input: CreateTicketOrderInput) {
  const guards = await getOperationalGuards();
  if (!guards.ticketCheckoutEnabled) {
    throw new OrderDomainError("As vendas oficiais ainda não estão habilitadas em produção.", 503);
  }

  await releaseExpiredReservations();

  const mergedItems = mergeQuantities(input.items, (i) => i.ticketLotId);
  const rawBuyerAccessToken = generateOpaqueToken(32);
  const buyerAccessTokenHash = hashOpaqueToken(rawBuyerAccessToken);
  const now = new Date();
  const reservationExpiresAt = new Date(now.getTime() + guards.settings.reservationTtlMinutes * 60_000);

  if (mergedItems.length > MAX_ORDER_LINES) {
    throw new OrderDomainError(`Máximo de ${MAX_ORDER_LINES} lotes diferentes por pedido.`, 400);
  }

  const createdOrder = await prisma.$transaction(async (tx) => {
    await lockEventRow(tx, input.eventId);
    await assertBuyerOpenOrdersLimit(tx, input.buyerEmail, input.authenticatedUserId);
    const event = await tx.event.findUnique({
      where: { id: input.eventId },
      include: { ticketLots: true },
    });

    if (!event) {
      throw new OrderDomainError("Evento não encontrado.", 404);
    }
    if (event.status !== EventStatus.PUBLISHED || !event.salesOpen) {
      throw new OrderDomainError("As vendas para este evento não estão abertas.", 409);
    }

    const lotIds = mergedItems.map((i) => i.id);
    await lockTicketLotRows(tx, lotIds);

    const lots = await tx.ticketLot.findMany({
      where: { id: { in: lotIds }, eventId: event.id },
    });
    const lotMap = new Map(lots.map((l) => [l.id, l]));

    const allEventLots = await tx.ticketLot.findMany({
      where: { eventId: event.id },
      select: { quantityReserved: true, quantitySold: true },
    });
    const eventOccupied = allEventLots.reduce(
      (sum, l) => sum + l.quantityReserved + l.quantitySold,
      0
    );
    const totalRequested = mergedItems.reduce((sum, i) => sum + i.quantity, 0);

    if (eventOccupied + totalRequested > event.totalCapacity) {
      throw new OrderDomainError("Capacidade total do evento esgotada para esta quantidade.", 409);
    }

    let subtotalCents = 0;
    const orderItemsData: Array<{
      itemType: OrderType;
      ticketLotId: string;
      titleSnapshot: string;
      variantSnapshot: string;
      unitPriceCentsSnapshot: number;
      quantity: number;
      totalCentsSnapshot: number;
    }> = [];

    for (const reqItem of mergedItems) {
      const lot = lotMap.get(reqItem.id);
      if (!lot) {
        throw new OrderDomainError("Lote inválido para este evento.", 400);
      }
      if (!lot.active) {
        throw new OrderDomainError(`O lote "${lot.name}" está inativo.`, 409);
      }
      if (lot.salesStartAt && lot.salesStartAt > now) {
        throw new OrderDomainError(`As vendas do lote "${lot.name}" ainda não iniciaram.`, 409);
      }
      if (lot.salesEndAt && lot.salesEndAt < now) {
        throw new OrderDomainError(`O período de vendas do lote "${lot.name}" já encerrou.`, 409);
      }
      if (reqItem.quantity > lot.maxPerOrder) {
        throw new OrderDomainError(
          `Limite máximo de ${lot.maxPerOrder} ingresso(s) por pedido no lote "${lot.name}".`,
          400
        );
      }

      const available = lot.quantityTotal - lot.quantityReserved - lot.quantitySold;
      if (available < reqItem.quantity) {
        throw new OrderDomainError(`Quantidade indisponível no lote "${lot.name}".`, 409);
      }

      await tx.ticketLot.update({
        where: { id: lot.id },
        data: { quantityReserved: { increment: reqItem.quantity } },
      });

      const lineTotal = lot.priceCents * reqItem.quantity;
      subtotalCents += lineTotal;
      orderItemsData.push({
        itemType: OrderType.TICKET,
        ticketLotId: lot.id,
        titleSnapshot: event.title,
        variantSnapshot: lot.name,
        unitPriceCentsSnapshot: lot.priceCents,
        quantity: reqItem.quantity,
        totalCentsSnapshot: lineTotal,
      });
    }

    const user = await resolveOrderBuyerUserTx(tx, {
      authenticatedUserId: input.authenticatedUserId,
      buyerName: input.buyerName,
      buyerEmail: input.buyerEmail,
      buyerPhone: input.buyerPhone,
    });

    const order = await tx.order.create({
      data: {
        code: await generateUniqueReadableCode("DEL", async (candidate) =>
          Boolean(await tx.order.findUnique({ where: { code: candidate }, select: { id: true } }))
        ),
        buyerAccessTokenHash,
        userId: user.id,
        orderType: OrderType.TICKET,
        eventId: event.id,
        buyerNameSnapshot: input.buyerName.trim(),
        buyerEmailSnapshot: normalizeEmail(input.buyerEmail),
        buyerPhoneSnapshot: input.buyerPhone?.trim() || null,
        subtotalCents,
        deliveryFeeCents: 0, // Ingressos nunca cobram frete
        totalCents: subtotalCents,
        status: OrderStatus.PENDING_PAYMENT,
        reservationExpiresAt,
        items: { create: orderItemsData },
        reservations: {
          create: mergedItems.map((i) => ({
            ticketLotId: i.id,
            quantity: i.quantity,
            status: ReservationStatus.ACTIVE,
            expiresAt: reservationExpiresAt,
          })),
        },
      },
      include: { items: true },
    });

    await recordAuditLog(
      {
        actorUserId: user.id,
        actorRole: user.role,
        action: "ORDER_TICKET_CREATED",
        entityType: "Order",
        entityId: order.id,
        summary: `Reserva de ingresso criada (${order.code})`,
        metadata: { totalCents: order.totalCents, itemCount: totalRequested },
      },
      tx
    );

    return order;
  });

  const paymentAttempt = await createPixOrKeepOrderAccess(createdOrder.id, rawBuyerAccessToken);
  return {
    order: createdOrder,
    paymentAttempt,
    rawBuyerAccessToken,
  };
}

export async function createProductOrder(input: CreateProductOrderInput) {
  const guards = await getOperationalGuards();
  if (!guards.deliveryConfigured) {
    throw new OrderDomainError(
      "Taxa e prazo de entrega ainda não foram configurados pela organização.",
      503
    );
  }
  if (!guards.productCheckoutEnabled) {
    throw new OrderDomainError("As vendas da loja ainda não estão habilitadas em produção.", 503);
  }

  if (!isAraxaDeliveryAddress(input.delivery.city, input.delivery.state)) {
    throw new OrderDomainError(
      "Entregas disponíveis somente dentro de Araxá/MG. Verifique cidade e estado informados.",
      422
    );
  }

  await releaseExpiredReservations();

  const mergedItems = mergeQuantities(input.items, (i) => i.variantId);
  assertProductOrderLimits(mergedItems);
  const rawBuyerAccessToken = generateOpaqueToken(32);
  const buyerAccessTokenHash = hashOpaqueToken(rawBuyerAccessToken);
  const now = new Date();
  const reservationExpiresAt = new Date(now.getTime() + guards.settings.reservationTtlMinutes * 60_000);

  const deliveryFeeCents = guards.settings.deliveryFeeCents!;
  const deliveryDeadlineText = guards.settings.deliveryDeadlineText!;

  const createdOrder = await prisma.$transaction(async (tx) => {
    await assertBuyerOpenOrdersLimit(tx, input.buyerEmail, input.authenticatedUserId);
    const variantIds = mergedItems.map((i) => i.id);
    await lockProductVariantRows(tx, variantIds);

    const variants = await tx.productVariant.findMany({
      where: { id: { in: variantIds } },
      include: { product: true },
    });
    const variantMap = new Map(variants.map((v) => [v.id, v]));

    let subtotalCents = 0;
    const orderItemsData: Array<{
      itemType: OrderType;
      productId: string;
      variantId: string;
      titleSnapshot: string;
      variantSnapshot: string;
      unitPriceCentsSnapshot: number;
      quantity: number;
      totalCentsSnapshot: number;
    }> = [];

    for (const reqItem of mergedItems) {
      const variant = variantMap.get(reqItem.id);
      if (!variant) {
        throw new OrderDomainError("Variante de produto não encontrada.", 404);
      }
      if (
        variant.product.isConcept ||
        variant.product.status !== ProductStatus.ACTIVE ||
        !variant.active
      ) {
        throw new OrderDomainError(
          `O produto "${variant.product.name}" (${variant.label}) não está disponível para venda.`,
          409
        );
      }
      if (variant.stockAvailable < reqItem.quantity) {
        throw new OrderDomainError(
          `Estoque insuficiente para "${variant.product.name}" (${variant.label}).`,
          409
        );
      }

      await tx.productVariant.update({
        where: { id: variant.id },
        data: {
          stockAvailable: { decrement: reqItem.quantity },
          stockReserved: { increment: reqItem.quantity },
        },
      });

      const lineTotal = variant.priceCents * reqItem.quantity;
      subtotalCents += lineTotal;
      orderItemsData.push({
        itemType: OrderType.PRODUCT,
        productId: variant.productId,
        variantId: variant.id,
        titleSnapshot: variant.product.name,
        variantSnapshot: variant.label,
        unitPriceCentsSnapshot: variant.priceCents,
        quantity: reqItem.quantity,
        totalCentsSnapshot: lineTotal,
      });
    }

    const user = await resolveOrderBuyerUserTx(tx, {
      authenticatedUserId: input.authenticatedUserId,
      buyerName: input.buyerName,
      buyerEmail: input.buyerEmail,
      buyerPhone: input.buyerPhone,
    });

    const totalCents = subtotalCents + deliveryFeeCents;
    const order = await tx.order.create({
      data: {
        code: await generateUniqueReadableCode("DEL", async (candidate) =>
          Boolean(await tx.order.findUnique({ where: { code: candidate }, select: { id: true } }))
        ),
        buyerAccessTokenHash,
        userId: user.id,
        orderType: OrderType.PRODUCT,
        buyerNameSnapshot: input.buyerName.trim(),
        buyerEmailSnapshot: normalizeEmail(input.buyerEmail),
        buyerPhoneSnapshot: input.buyerPhone.trim(),
        subtotalCents,
        deliveryFeeCents,
        totalCents,
        status: OrderStatus.PENDING_PAYMENT,
        reservationExpiresAt,
        items: { create: orderItemsData },
        reservations: {
          create: mergedItems.map((i) => ({
            variantId: i.id,
            quantity: i.quantity,
            status: ReservationStatus.ACTIVE,
            expiresAt: reservationExpiresAt,
          })),
        },
        delivery: {
          create: {
            recipientName: input.delivery.recipientName.trim(),
            recipientPhone: input.delivery.recipientPhone.trim(),
            street: input.delivery.street.trim(),
            number: input.delivery.number.trim(),
            complement: input.delivery.complement?.trim() || null,
            neighborhood: input.delivery.neighborhood.trim(),
            city: "Araxá",
            state: "MG",
            zipCode: input.delivery.zipCode.trim(),
            notes: input.delivery.notes?.trim() || null,
            feeCents: deliveryFeeCents,
            estimatedDeadlineText: deliveryDeadlineText,
            status: DeliveryStatus.AWAITING_PREPARATION,
          },
        },
      },
      include: { items: true, delivery: true },
    });

    for (const reqItem of mergedItems) {
      await tx.inventoryMovement.create({
        data: {
          variantId: reqItem.id,
          orderId: order.id,
          actorUserId: user.id,
          type: InventoryMovementType.RESERVE,
          quantityDeltaAvailable: -reqItem.quantity,
          quantityDeltaReserved: reqItem.quantity,
          reason: `Reserva de checkout para o pedido ${order.code}`,
        },
      });
    }

    await recordAuditLog(
      {
        actorUserId: user.id,
        actorRole: user.role,
        action: "ORDER_PRODUCT_CREATED",
        entityType: "Order",
        entityId: order.id,
        summary: `Pedido de loja criado (${order.code}) com entrega em Araxá/MG`,
        metadata: { totalCents: order.totalCents, deliveryFeeCents },
      },
      tx
    );

    return order;
  });

  const paymentAttempt = await createPixOrKeepOrderAccess(createdOrder.id, rawBuyerAccessToken);
  return {
    order: createdOrder,
    paymentAttempt,
    rawBuyerAccessToken,
  };
}
