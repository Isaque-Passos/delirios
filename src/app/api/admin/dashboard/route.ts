import {
  OrderStatus,
  PaymentAttemptStatus,
  RefundStatus,
  SupportStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { getSiteSettings } from "@/lib/settings/settings";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole([UserRole.ADMIN]);
    await releaseExpiredReservationsThrottled();

    const [
      ticketsSoldCount,
      paidOrdersAgg,
      approvedRefundsAgg,
      lowStockVariants,
      pendingSupportCount,
      pendingCancellationsCount,
      reconciliationCount,
      events,
      products,
      orders,
      deliveries,
      cancellations,
      supportTickets,
      auditLogs,
      settings,
    ] = await Promise.all([
      prisma.ticket.count({
        where: { status: { in: [TicketStatus.VALID, TicketStatus.USED] } },
      }),
      prisma.order.aggregate({
        where: { status: { in: [OrderStatus.PAID, OrderStatus.PARTIALLY_REFUNDED, OrderStatus.REFUNDED, OrderStatus.REFUND_REQUESTED] } },
        _count: { id: true },
        _sum: { totalCents: true },
      }),
      prisma.refund.aggregate({
        where: { status: RefundStatus.APPROVED },
        _count: { id: true },
        _sum: { amountCents: true },
      }),
      prisma.productVariant.findMany({
        where: { active: true, stockAvailable: { lte: 5 }, product: { isConcept: false } },
        include: { product: { select: { name: true, status: true } } },
        orderBy: { stockAvailable: "asc" },
      }),
      prisma.supportTicket.count({
        where: { status: { in: [SupportStatus.OPEN, SupportStatus.IN_PROGRESS] } },
      }),
      prisma.cancellationRequest.count({
        where: { status: { in: ["REQUESTED", "UNDER_REVIEW"] } },
      }),
      prisma.order.count({
        where: { status: OrderStatus.NEEDS_RECONCILIATION },
      }),
      prisma.event.findMany({
        orderBy: [{ createdAt: "desc" }],
        include: { ticketLots: { orderBy: { sortOrder: "asc" } } },
      }),
      prisma.product.findMany({
        orderBy: [{ isConcept: "asc" }, { createdAt: "desc" }],
        include: { variants: { orderBy: { label: "asc" } } },
      }),
      prisma.order.findMany({
        orderBy: { createdAt: "desc" },
        take: 40,
        include: {
          items: true,
          paymentAttempts: { orderBy: { createdAt: "desc" }, take: 1 },
          delivery: true,
          tickets: { select: { id: true, code: true, status: true, usedAt: true } },
        },
      }),
      prisma.delivery.findMany({
        orderBy: { createdAt: "desc" },
        take: 40,
        include: { order: { select: { code: true, status: true, buyerNameSnapshot: true } } },
      }),
      prisma.cancellationRequest.findMany({
        orderBy: { createdAt: "desc" },
        take: 40,
        include: {
          order: { select: { code: true, orderType: true, totalCents: true, status: true } },
          refunds: { orderBy: { createdAt: "desc" } },
        },
      }),
      prisma.supportTicket.findMany({
        orderBy: { updatedAt: "desc" },
        take: 40,
        include: {
          order: { select: { code: true } },
          messages: { orderBy: { createdAt: "asc" } },
        },
      }),
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 30,
        include: { actor: { select: { name: true, role: true } } },
      }),
      getSiteSettings(),
    ]);

    // Pedidos pagos com mais de uma cobrança Pix aprovada (cliente pagou duas vezes)
    const duplicateGroups = await prisma.paymentAttempt.groupBy({
      by: ["orderId"],
      where: { status: PaymentAttemptStatus.APPROVED, order: { status: OrderStatus.PAID } },
      _count: { id: true },
      having: { id: { _count: { gt: 1 } } },
    });
    const duplicateOrders = duplicateGroups.length
      ? await prisma.order.findMany({
          where: { id: { in: duplicateGroups.map((g) => g.orderId) } },
          select: {
            id: true,
            code: true,
            buyerNameSnapshot: true,
            paymentAttempts: {
              where: { status: PaymentAttemptStatus.APPROVED },
              orderBy: [{ approvedAt: "asc" }, { createdAt: "asc" }],
              select: {
                id: true,
                amountCents: true,
                approvedAt: true,
                refunds: { select: { status: true } },
              },
            },
          },
        })
      : [];
    const duplicatePayments = duplicateOrders.flatMap((order) =>
      order.paymentAttempts
        .slice(1)
        .filter(
          (attempt) =>
            !attempt.refunds.some(
              (r) => r.status === RefundStatus.APPROVED || r.status === RefundStatus.PROCESSING
            )
        )
        .map((attempt) => ({
          orderId: order.id,
          orderCode: order.code,
          buyerName: order.buyerNameSnapshot,
          paymentAttemptId: attempt.id,
          amountCents: attempt.amountCents,
          approvedAt: attempt.approvedAt,
        }))
    );

    const processingRefundsCount = await prisma.refund.count({
      where: { status: RefundStatus.PROCESSING },
    });

    return jsonOk({
      duplicatePayments,
      metrics: {
        processingRefundsCount,
        duplicatePaymentsCount: duplicatePayments.length,
        ticketsSold: ticketsSoldCount,
        paidOrders: paidOrdersAgg._count.id,
        grossRevenueCents: paidOrdersAgg._sum.totalCents ?? 0,
        refundsCount: approvedRefundsAgg._count.id,
        refundsTotalCents: approvedRefundsAgg._sum.amountCents ?? 0,
        lowStockCount: lowStockVariants.length,
        pendingSupportCount,
        pendingCancellationsCount,
        reconciliationCount,
      },
      lowStockVariants,
      events,
      products,
      orders: orders.map((o) => ({ ...o, buyerAccessTokenHash: undefined })),
      deliveries,
      cancellations,
      supportTickets,
      auditLogs,
      settings,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
