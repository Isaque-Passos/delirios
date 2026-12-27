import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";

const DEFAULT_ABOUT_SUMMARY =
  "A Atlética Delírio é a atlética do curso de Biomedicina do UNIARAXÁ, em Araxá/MG, com foco em festas, encontros e integração universitária abertos aos estudantes e ao público.";

const DEFAULT_COMMISSION_TEXT =
  "A participação nas atividades da Atlética Delírio é aberta a todos os alunos do curso de Biomedicina. O ingresso na comissão organizadora acontece por meio de inscrição e votação interna quando houver abertura de vagas.";

export async function getSiteSettings() {
  let settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
  });

  if (!settings) {
    settings = await prisma.siteSettings.create({
      data: {
        id: "default",
        athleticName: "Atlética Delírio",
        courseName: "Biomedicina",
        institutionName: "UNIARAXÁ",
        cityState: "Araxá/MG",
        instagramHandle: "@atleticadelirio_",
        aboutSummary: DEFAULT_ABOUT_SUMMARY,
        commissionJoinText: DEFAULT_COMMISSION_TEXT,
        boardMembersJson: [],
      },
    });
  }

  return settings;
}

export async function getOperationalGuards() {
  const env = getEnv();
  const settings = await getSiteSettings();

  const isHomologation =
    env.appEnv !== "production" ||
    !env.mercadoPagoReady ||
    !env.receivingAccountReady ||
    !env.salesEnabledEnv ||
    !settings.salesEnabled;

  const salesOpenInProduction =
    env.salesEnabledEnv && settings.salesEnabled && env.receivingAccountReady && env.mercadoPagoReady;

  const ticketCheckoutEnabled =
    env.appEnv !== "production" ? true : salesOpenInProduction;

  const deliveryConfigured =
    settings.deliveryConfigReady &&
    settings.deliveryFeeCents !== null &&
    Boolean(settings.deliveryDeadlineText?.trim());

  const productCheckoutEnabled =
    deliveryConfigured &&
    (env.appEnv !== "production" ? true : salesOpenInProduction);

  return {
    env,
    settings,
    isHomologation,
    ticketCheckoutEnabled,
    deliveryConfigured,
    productCheckoutEnabled,
  };
}
