import { getCurrentSessionUser } from "@/lib/auth/session";
import { getOperationalGuards } from "@/lib/settings/settings";
import { CartCheckoutClient } from "@/components/CartCheckoutClient";

export const dynamic = "force-dynamic";

export default async function CarrinhoPage() {
  const [user, guards] = await Promise.all([
    getCurrentSessionUser(),
    getOperationalGuards(),
  ]);

  return (
    <section className="surface-cream" style={{ padding: "56px 0", minHeight: "70vh" }}>
      <div className="container" style={{ maxWidth: "1040px" }}>
        <p className="eyebrow eyebrow-wine">CARRINHO E CHECKOUT DA LOJA</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 62px)", color: "var(--wine)", marginBottom: "10px" }}>
          Finalizar pedido de produtos
        </h1>
        <p style={{ color: "var(--ink-muted)", marginBottom: "28px" }}>
          Regra do MVP: compras da loja e de ingressos são feitas em pedidos separados. O estoque selecionado só é reservado no servidor ao confirmar a geração do Pix.
        </p>

        <CartCheckoutClient
          defaultName={user?.name ?? ""}
          defaultEmail={user?.email ?? ""}
          defaultPhone={user?.phone ?? ""}
          checkoutEnabled={guards.productCheckoutEnabled}
        />
      </div>
    </section>
  );
}
