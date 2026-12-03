import { redirect } from "next/navigation";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { BuyerAccountClient } from "@/components/BuyerAccountClient";

export const dynamic = "force-dynamic";

export default async function MinhaContaPage() {
  const user = await getCurrentSessionUser();
  if (!user) {
    redirect("/entrar");
  }

  return (
    <section className="surface-black" style={{ padding: "56px 0", minHeight: "75vh" }}>
      <div className="container" style={{ maxWidth: "1060px" }}>
        <BuyerAccountClient
          userName={user.name}
          userEmail={user.email}
          userRole={user.role}
        />
      </div>
    </section>
  );
}
