import { processMercadoPagoWebhook } from "@/lib/payments/service";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export async function POST(request: Request) {
  try {
    const url = new URL(request.url);
    const queryDataId = url.searchParams.get("data.id") ?? url.searchParams.get("id");
    const xSignature = request.headers.get("x-signature");
    const xRequestId = request.headers.get("x-request-id");
    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const result = await processMercadoPagoWebhook({
      xSignature,
      xRequestId,
      queryDataId,
      payload,
    });

    return jsonOk(result, 200);
  } catch (err) {
    return handleRouteError(err);
  }
}
