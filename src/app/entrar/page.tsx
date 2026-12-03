import { redirect } from "next/navigation";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { AuthPageClient } from "@/components/AuthPageClient";

export const dynamic = "force-dynamic";

export default async function EntrarPage({
  searchParams,
}: {
  searchParams: Promise<{ erro?: string }>;
}) {
  const [user, sp] = await Promise.all([getCurrentSessionUser(), searchParams]);
  if (user) {
    if (user.role === "ADMIN") redirect("/admin");
    if (user.role === "DOORKEEPER") redirect("/portaria");
    redirect("/minha-conta");
  }

  return (
    <section className="surface-black" style={{ padding: "64px 0", minHeight: "70vh" }}>
      <div className="container" style={{ maxWidth: "560px" }}>
        <p className="eyebrow eyebrow-gold">ACESSO SEGURO</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 56px)", marginBottom: "18px" }}>
          Entrar na Atlética Delírio
        </h1>
        <AuthPageClient initialError={sp.erro} />
      </div>
    </section>
  );
}
