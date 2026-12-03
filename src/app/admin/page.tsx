import { redirect } from "next/navigation";
import { UserRole } from "@prisma/client";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { AdminPanelClient } from "@/components/AdminPanelClient";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const user = await getCurrentSessionUser();
  if (!user) {
    redirect("/entrar");
  }

  if (user.role !== UserRole.ADMIN) {
    return (
      <section className="surface-black" style={{ padding: "64px 0", minHeight: "65vh" }}>
        <div className="container" style={{ maxWidth: "680px" }}>
          <div role="alert" className="alert alert-error">
            Acesso negado: o painel administrativo é restrito a administradores.
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="surface-black" style={{ padding: "48px 0", minHeight: "75vh" }}>
      <div className="container">
        <AdminPanelClient />
      </div>
    </section>
  );
}
