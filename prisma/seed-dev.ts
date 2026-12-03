import {
  EventStatus,
  InventoryMovementType,
  ProductStatus,
  UserRole,
} from "@prisma/client";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { runBaseSeed } from "./seed";

const prisma = new PrismaClient();

/**
 * Seed exclusivo para desenvolvimento e homologação.
 * Bloqueado automaticamente se APP_ENV=production.
 */
export async function runDevSeed(client: PrismaClient = prisma) {
  if (process.env.APP_ENV === "production") {
    throw new Error("seed-dev.ts NÃO pode ser executado quando APP_ENV=production.");
  }

  await runBaseSeed(client);

  // Configurações comerciais de homologação para validar fluxos completos
  await client.siteSettings.update({
    where: { id: "default" },
    data: {
      deliveryFeeCents: 1000, // R$ 10,00 (exemplo de homologação)
      deliveryDeadlineText: "Até 3 dias úteis em Araxá/MG (homologação)",
      deliveryConfigReady: true,
      salesEnabled: false,
      receivingAccountSummary:
        "Homologação ativa (adaptador de testes Pix). Conta recebedora real pendente.",
      privacyPolicyText:
        "[RASCUNHO DE HOMOLOGAÇÃO] Coletamos apenas nome, e-mail, contato e endereço de entrega em Araxá/MG quando aplicável. O texto jurídico final será validado pela organização.",
      cancellationPolicyText:
        "[RASCUNHO DE HOMOLOGAÇÃO] Solicitações de cancelamento passam por análise administrativa antes da execução de reembolso. As regras comerciais definitivas ainda serão aprovadas pela organização.",
      deliveryPolicyText:
        "[RASCUNHO DE HOMOLOGAÇÃO] Entregas locais realizadas somente dentro de Araxá/MG conforme taxa e prazo exibidos no checkout antes do pagamento.",
    },
  });

  const devHash = await bcrypt.hash("DelirioHomolog!2026", 12);

  const admin = await client.user.upsert({
    where: { email: "admin@delirio.local" },
    create: {
      name: "Admin Homologação",
      email: "admin@delirio.local",
      phone: "(34) 99999-0001",
      passwordHash: devHash,
      role: UserRole.ADMIN,
    },
    update: {},
  });

  const doorkeeper = await client.user.upsert({
    where: { email: "portaria@delirio.local" },
    create: {
      name: "Operador Portaria Homologação",
      email: "portaria@delirio.local",
      phone: "(34) 99999-0002",
      passwordHash: devHash,
      role: UserRole.DOORKEEPER,
    },
    update: {},
  });

  await client.user.upsert({
    where: { email: "comprador@delirio.local" },
    create: {
      name: "Comprador Homologação",
      email: "comprador@delirio.local",
      phone: "(34) 99999-0003",
      passwordHash: devHash,
      role: UserRole.BUYER,
    },
    update: {},
  });

  const startsAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 20);
  const endsAt = new Date(startsAt.getTime() + 1000 * 60 * 60 * 6);

  const sampleEvent = await client.event.upsert({
    where: { slug: "integracao-delirio-homologacao" },
    create: {
      slug: "integracao-delirio-homologacao",
      title: "Integração Delírio [Exemplo de Homologação]",
      description:
        "Evento fictício exclusivo para testar reservas, pagamento Pix em homologação, emissão de QR Code e check-in na portaria.",
      imageUrl: "/assets/mascote.jpg",
      venueName: "Espaço Universitário [Homologação]",
      venueAddress: "Araxá - MG (endereço de teste)",
      city: "Araxá/MG",
      startsAt,
      endsAt,
      totalCapacity: 100,
      rulesText:
        "Item exclusivo de homologação. Apresente o QR Code individual na portaria. Proibida reentrada após validação.",
      status: EventStatus.PUBLISHED,
      salesOpen: true,
      isSample: true,
      ticketLots: {
        create: [
          {
            name: "1º Lote Homologação",
            priceCents: 3500,
            quantityTotal: 60,
            maxPerOrder: 4,
            sortOrder: 1,
            active: true,
          },
          {
            name: "2º Lote Homologação",
            priceCents: 4500,
            quantityTotal: 40,
            maxPerOrder: 4,
            sortOrder: 2,
            active: true,
          },
        ],
      },
    },
    update: {},
  });

  await client.doorkeeperAssignment.upsert({
    where: {
      userId_eventId: { userId: doorkeeper.id, eventId: sampleEvent.id },
    },
    create: {
      userId: doorkeeper.id,
      eventId: sampleEvent.id,
      active: true,
    },
    update: { active: true },
  });

  const existingSampleProduct = await client.product.findUnique({
    where: { slug: "moletom-homologacao-delirio" },
  });

  if (!existingSampleProduct) {
    const product = await client.product.create({
      data: {
        slug: "moletom-homologacao-delirio",
        name: "Moletom Delírio [Exemplo de Homologação]",
        description:
          "Item exclusivo de homologação para validar variantes, reserva de estoque em banco, checkout com entrega em Araxá/MG e histórico de movimentação.",
        imagesJson: ["/assets/escudo.jpg"],
        basePriceCents: 11900,
        status: ProductStatus.ACTIVE,
        isConcept: false,
        isSample: true,
        variants: {
          create: [
            {
              sku: "DEL-MOL-HOM-P",
              label: "Vinho / P",
              size: "P",
              color: "Vinho",
              priceCents: 11900,
              stockAvailable: 8,
              stockReserved: 0,
              active: true,
            },
            {
              sku: "DEL-MOL-HOM-M",
              label: "Vinho / M",
              size: "M",
              color: "Vinho",
              priceCents: 11900,
              stockAvailable: 12,
              stockReserved: 0,
              active: true,
            },
            {
              sku: "DEL-MOL-HOM-G",
              label: "Preto / G",
              size: "G",
              color: "Preto",
              priceCents: 11900,
              stockAvailable: 5,
              stockReserved: 0,
              active: true,
            },
          ],
        },
      },
      include: { variants: true },
    });

    for (const v of product.variants) {
      await client.inventoryMovement.create({
        data: {
          variantId: v.id,
          actorUserId: admin.id,
          type: InventoryMovementType.RESTOCK,
          quantityDeltaAvailable: v.stockAvailable,
          quantityDeltaReserved: 0,
          reason: "Carga inicial de homologação",
        },
      });
    }
  }
}

if (require.main === module) {
  runDevSeed()
    .then(() => {
      console.log("Seed de homologação/desenvolvimento concluído.");
    })
    .catch((err) => {
      console.error("Erro no seed de homologação:", err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
