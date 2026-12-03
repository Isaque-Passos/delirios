import { getEnv } from "@/lib/env";
import { OrderTrackingClient } from "@/components/OrderTrackingClient";

export const dynamic = "force-dynamic";

export default async function PedidoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const env = getEnv();

  return (
    <section className="surface-black" style={{ padding: "56px 0", minHeight: "75vh" }}>
      <div className="container" style={{ maxWidth: "980px" }}>
        <OrderTrackingClient
          orderId={id}
          showHomologSimulator={!env.isProduction && env.paymentMode === "homologation"}
        />
      </div>
    </section>
  );
}
