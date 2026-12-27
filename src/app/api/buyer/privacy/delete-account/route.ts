import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { clearSessionCookie, requireSessionUser, verifyPassword } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/audit/audit";
import { anonymizeUserAccount } from "@/lib/privacy/data-subject";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const schema = z.object({
  confirm: z.literal("EXCLUIR", { error: 'Digite EXCLUIR para confirmar.' }),
  password: z.string().max(120).optional(),
});

/** Exclusão (anonimização) da conta pelo próprio titular — LGPD art. 18, VI. */
export async function POST(request: Request) {
  try {
    const sessionUser = await requireSessionUser();
    const limit = await checkRateLimit(`privacy:delete:${sessionUser.id}`, 5, 60_000 * 15);
    if (!limit.allowed) {
      return jsonError("Muitas tentativas. Aguarde alguns minutos.", 429);
    }

    const body = await parseJsonBody(request, schema);

    const user = await prisma.user.findUnique({
      where: { id: sessionUser.id },
      select: { passwordHash: true },
    });
    if (user?.passwordHash) {
      const ok = body.password ? await verifyPassword(body.password, user.passwordHash) : false;
      if (!ok) return jsonError("Senha incorreta. Confirme sua senha atual para excluir a conta.", 401);
    }

    await anonymizeUserAccount(sessionUser.id);
    await clearSessionCookie();

    return jsonOk({ message: "Sua conta foi excluída e seus dados pessoais foram anonimizados." });
  } catch (err) {
    return handleRouteError(err);
  }
}
