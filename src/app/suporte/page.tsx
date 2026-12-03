import { prisma } from "@/lib/db/prisma";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { getSiteSettings } from "@/lib/settings/settings";
import { SupportFormClient } from "@/components/SupportFormClient";

export const dynamic = "force-dynamic";

export default async function SuportePage() {
  const [user, settings] = await Promise.all([
    getCurrentSessionUser(),
    getSiteSettings(),
  ]);

  const userOrders = user
    ? await prisma.order.findMany({
        where: { userId: user.id },
        select: { id: true, code: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      })
    : [];

  return (
    <section className="surface-cream" style={{ padding: "64px 0" }}>
      <div className="container" style={{ maxWidth: "820px" }}>
        <p className="eyebrow eyebrow-wine">CONTATO E SUPORTE</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 62px)", color: "var(--wine)", marginBottom: "14px" }}>
          Atendimento Atlética Delírio
        </h1>
        <p style={{ color: "var(--ink-muted)", marginBottom: "28px" }}>
          {settings.supportChannelNote}
        </p>

        <div style={{ background: "#e9e2d6", padding: "28px", border: "1px solid var(--border-light)" }}>
          <SupportFormClient
            defaultName={user?.name ?? ""}
            defaultEmail={user?.email ?? ""}
            orders={userOrders}
          />
        </div>
      </div>
    </section>
  );
}
