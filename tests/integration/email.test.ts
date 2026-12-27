import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/prisma";
import * as session from "@/lib/auth/session";
import { setEmailTransportForTests, sendTransactionalEmail, type SendEmailInput } from "@/lib/email/mailer";
import { renderEmail } from "@/lib/email/templates";
import { POST as requestLink } from "@/app/api/auth/magic-link/route";
import { GET as openLink, POST as confirmLink } from "@/app/api/auth/magic-link/verify/route";

const EMAIL = "link-email@teste.local";

function askForLink() {
  return requestLink(
    new Request("http://127.0.0.1:3105/api/auth/magic-link", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL }),
    })
  );
}

function confirm(token: string) {
  return confirmLink(
    new Request("http://127.0.0.1:3105/api/auth/magic-link/verify", {
      method: "POST",
      body: new URLSearchParams({ token }),
    })
  );
}

async function cleanUp() {
  await prisma.emailLog.deleteMany({ where: { toEmail: EMAIL } });
  await prisma.authToken.deleteMany({ where: { email: EMAIL } });
  const user = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (user) {
    await prisma.auditLog.deleteMany({ where: { actorUserId: user.id } });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

describe("E-mail transacional e link de login", () => {
  beforeEach(async () => {
    await cleanUp();
    vi.spyOn(session, "getRequestClientKey").mockResolvedValue(`email-test-${Date.now()}-${Math.random()}`);
  });

  afterEach(() => {
    setEmailTransportForTests(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await cleanUp();
    await prisma.$disconnect();
  });

  it("abrir o link não gasta o token; só o botão entra, e uma única vez", async () => {
    const sent: SendEmailInput[] = [];
    setEmailTransportForTests({
      providerName: "fake",
      async deliver(input) {
        sent.push(input);
        return { messageId: "1" };
      },
    });
    const setCookie = vi.spyOn(session, "setSessionCookie").mockResolvedValue();

    expect((await askForLink()).status).toBe(200);
    const link = new URL(sent[0].text.match(/https?:\/\/\S+/)![0]);
    expect(link.pathname).toBe("/entrar/confirmar");
    expect(sent[0].html).toContain(link.href);
    const token = link.searchParams.get("token")!;

    const opened = await openLink(new Request(`http://x.local/api/auth/magic-link/verify?token=${token}`));
    expect(opened.headers.get("location")).toBe(`/entrar/confirmar?token=${token}`);
    expect(setCookie).not.toHaveBeenCalled();

    const first = await confirm(token);
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe("/minha-conta");
    expect(setCookie).toHaveBeenCalledTimes(1);

    expect((await confirm(token)).headers.get("location")).toBe("/entrar?erro=link-expirado");
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  it("avisa quando o e-mail falha ou quando o envio real está desligado", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setEmailTransportForTests({
      providerName: "fake",
      async deliver() {
        throw new Error("limite diário");
      },
    });
    expect((await askForLink()).status).toBe(503);

    setEmailTransportForTests(null);
    expect((await askForLink()).status).toBe(503);
  });

  it("envia pelo Resend com remetente, HTML e resposta para o e-mail oficial", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EMAIL_MODE", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_teste");
    vi.stubEnv("EMAIL_FROM", "Atlética Delírio <nao-responda@exemplo.invalid>");
    vi.spyOn(prisma.siteSettings, "findUnique").mockResolvedValue({ officialEmail: "oficial@exemplo.invalid" } as never);
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "abc" }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendTransactionalEmail({ to: EMAIL, subject: "Oi", text: "t", html: "<p>t</p>", template: "teste" });

    expect(result.status).toBe("SENT");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe("Bearer re_teste");
    expect(JSON.parse(init.body)).toMatchObject({
      from: "Atlética Delírio <nao-responda@exemplo.invalid>",
      to: [EMAIL],
      reply_to: "oficial@exemplo.invalid",
      html: "<p>t</p>",
    });
  });

  it("escapa dados do comprador no HTML", () => {
    const { html } = renderEmail({
      heading: "Oi",
      paragraphs: ['<img src=x onerror="alert(1)">'],
      action: { label: "Abrir", url: "https://exemplo.invalid/?a=1&b=2" },
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("?a=1&amp;b=2");
  });
});
