import { redirect } from "next/navigation";
import { UserRole } from "@prisma/client";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { PortariaClient } from "@/components/PortariaClient";

export const dynamic = "force-dynamic";

export default async function PortariaPage() {
  const user = await getCurrentSessionUser();
  if (!user) {
    redirect("/entrar");
  }

  if (user.role !== UserRole.DOORKEEPER && user.role !== UserRole.ADMIN) {
    return (
      <section className="surface-black" style={{ padding: "64px 0", minHeight: "65vh" }}>
        <div className="container" style={{ maxWidth: "680px" }}>
          <div role="alert" className="alert alert-error">
            Acesso restrito a operadores de portaria e administradores autorizados.
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="surface-black" style={{ padding: "48px 0", minHeight: "75vh" }}>
      <div className="container" style={{ maxWidth: "820px" }}>
        <PortariaClient operatorName={user.name} />
      </div>
    </section>
  );
}
