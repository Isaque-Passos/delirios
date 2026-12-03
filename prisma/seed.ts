import { PrismaClient, EventStatus, ProductStatus, UserRole } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

export async function runBaseSeed(client: PrismaClient = prisma) {
  await client.siteSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      athleticName: "Atlética Delírio",
      courseName: "Biomedicina",
      institutionName: "UNIARAXÁ",
      cityState: "Araxá/MG",
      instagramHandle: "@atleticadelirio_",
      officialEmail: null,
      supportChannelNote:
        "Atendimento via chamados na área do comprador e Instagram oficial @atleticadelirio_.",
      aboutSummary:
        "A Atlética Delírio representa os estudantes de Biomedicina do UNIARAXÁ em Araxá/MG, promovendo festas, encontros e integração universitária abertos aos alunos e ao público.",
      aboutHistory: "",
      commissionJoinText:
        "A participação na Atlética Delírio é aberta a todos os alunos de Biomedicina. O ingresso na comissão organizadora ocorre mediante inscrição e votação interna quando houver abertura de vagas.",
      boardMembersJson: [],
      privacyPolicyText: "",
      cancellationPolicyText: "",
      deliveryPolicyText: "",
      deliveryCity: "Araxá",
      deliveryState: "MG",
      deliveryFeeCents: null,
      deliveryDeadlineText: null,
      deliveryConfigReady: false,
      reservationTtlMinutes: 15,
      salesEnabled: false,
      receivingAccountSummary:
        "Conta recebedora e definição CPF/CNPJ pendentes de confirmação pela diretoria.",
    },
    update: {},
  });

  // Evento previsto mantido explicitamente em RASCUNHO até confirmação de data/local/valores
  await client.event.upsert({
    where: { slug: "calourada-de-biomedicina" },
    create: {
      slug: "calourada-de-biomedicina",
      title: "Calourada de Biomedicina — Atlética Delírio",
      description:
        "Primeiro encontro previsto para recepção dos novos alunos de Biomedicina do UNIARAXÁ, possivelmente no segundo dia de aulas. Data, local, horário e condições finais serão confirmados pela organização.",
      imageUrl: "/assets/mascote.jpg",
      venueName: "Local a confirmar em Araxá/MG",
      venueAddress: "A definir",
      city: "Araxá/MG",
      startsAt: null,
      totalCapacity: 100,
      rulesText:
        "Evento em rascunho. Regras específicas, classificação e política de entrada serão publicadas após confirmação oficial.",
      status: EventStatus.DRAFT,
      salesOpen: false,
      isSample: false,
    },
    update: {},
  });

  // Produtos conceituais da versão inicial: mantidos como rascunho/conceito, NUNCA vendáveis sem aprovação/preço/estoque
  const concepts = [
    {
      slug: "conceito-camiseta-delirio",
      name: "Camiseta Delírio (Conceito)",
      description:
        "Proposta conceitual de camiseta preta com o escudo da Atlética Delírio. Modelagem, tecido, tamanhos, preço e quantidade ainda dependem de definição oficial.",
      imagesJson: ["/assets/escudo.jpg"],
    },
    {
      slug: "conceito-caneca-delirio",
      name: "Caneca da Atlética Delírio (Conceito)",
      description:
        "Proposta conceitual de caneca vinho com a marca da Atlética Delírio. Formato, material, preço e tiragem serão definidos antes da abertura de vendas.",
      imagesJson: ["/assets/escudo.jpg"],
    },
    {
      slug: "conceito-kit-adesivos-delirio",
      name: "Kit de Adesivos Delírio (Conceito)",
      description:
        "Proposta conceitual de kit com o escudo oficial da Atlética Delírio. Formatos, acabamento, preço e estoque ainda serão confirmados.",
      imagesJson: ["/assets/logo-delirios.png"],
    },
  ];

  for (const item of concepts) {
    await client.product.upsert({
      where: { slug: item.slug },
      create: {
        slug: item.slug,
        name: item.name,
        description: item.description,
        imagesJson: item.imagesJson,
        basePriceCents: null,
        status: ProductStatus.DRAFT,
        isConcept: true,
        isSample: false,
      },
      update: {},
    });
  }

  // Conta administrativa inicial SOMENTE via variáveis de ambiente explícitas (sem senha padrão)
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD?.trim();
  if (adminEmail && adminPassword && adminPassword.length >= 10) {
    const hash = await bcrypt.hash(adminPassword, 12);
    await client.user.upsert({
      where: { email: adminEmail },
      create: {
        name: process.env.SEED_ADMIN_NAME?.trim() || "Administração Delírio",
        email: adminEmail,
        passwordHash: hash,
        role: UserRole.ADMIN,
        active: true,
      },
      update: {},
    });
  }
}

if (require.main === module) {
  runBaseSeed()
    .then(() => {
      console.log("Seed base concluído com sucesso.");
    })
    .catch((err) => {
      console.error("Erro no seed base:", err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
