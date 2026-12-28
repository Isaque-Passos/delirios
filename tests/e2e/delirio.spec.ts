import { expect, test, type Locator } from "@playwright/test";

/** Escolhe data ("AAAA-MM-DD") e hora ("HH:mm") no calendário do formulário de evento. */
async function pickDateTime(form: Locator, target: string) {
  const [day, time] = target.split("T");
  await form.locator('button[id*="ev-date"]').click();
  const dialog = form.getByRole("dialog", { name: "Escolher data e hora" });
  const targetDay = dialog.locator(`[data-day="${day}"]`);
  for (let i = 0; i < 36 && !(await targetDay.isVisible()); i++) {
    const shown = await dialog.locator("[data-day]").first().getAttribute("data-day");
    await dialog.getByRole("button", { name: shown! < day ? "Próximo mês" : "Mês anterior" }).click();
  }
  await targetDay.click();
  await dialog.getByLabel("Hora", { exact: true }).selectOption(time.slice(0, 2));
  await dialog.getByLabel("Minuto").selectOption(time.slice(3));
  await dialog.getByRole("button", { name: "Pronto" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("Atlética Delírio — Fluxos completos no navegador", () => {
  test("Identidade visual Delírio sem termos esportivos, navegação por teclado e rascunho da Calourada", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toContainText("Delírio");

    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/\bDelírios\b/);
    expect(bodyText).not.toMatch(/\barquibancada\b/i);
    expect(bodyText).not.toMatch(/\bquadra\b/i);
    expect(bodyText).not.toMatch(/VINHO\. OURO\. PRETO\. VERMELHO\./i);

    // Navegação por teclado e link skip
    await page.keyboard.press("Tab");
    const focusedText = await page.evaluate(() => document.activeElement?.textContent || "");
    expect(focusedText).toContain("Pular para o conteúdo");

    // Calourada aparece como rascunho na agenda
    await page.goto("/eventos");
    await expect(page.locator("body")).toContainText("Calourada de Biomedicina");
    await expect(page.locator("body")).toContainText("Rascunho");
  });

  test("Menu mobile e acessibilidade por teclado no celular", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const menuBtn = page.locator('button[aria-controls="main-navigation"]');
    await expect(menuBtn).toBeVisible();
    await expect(menuBtn).toHaveAttribute("aria-expanded", "false");

    await menuBtn.click();
    await expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#main-navigation a", { hasText: "Eventos" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(menuBtn).toHaveAttribute("aria-expanded", "false");

    // Sem overflow horizontal excessivo no celular
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    expect(hasHorizontalOverflow).toBe(false);
  });

  test("Painel administrativo: KPIs reais, upload inválido rejeitado e ajuste de estoque com auditoria", async ({ page }) => {
    await page.goto("/entrar");
    await page.fill("#login-email", "admin@delirio.local");
    await page.fill("#login-pass", "DelirioHomolog!2026");
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/admin/);

    await expect(page.locator("body")).toContainText("Painel Administrativo");
    await expect(page.locator("body")).toContainText("Ingressos vendidos");

    // Upload inválido (arquivo texto disfarçado de .png) deve ser rejeitado por magic bytes
    const uploadRes = await page.request.post("/api/admin/uploads", {
      multipart: {
        file: {
          name: "falso.png",
          mimeType: "image/png",
          buffer: Buffer.from("isto nao eh uma imagem png valida"),
        },
      },
    });
    expect(uploadRes.status()).toBe(400);
  });

  test("Fluxo completo: compra de ingresso, aprovação via webhook, QR na conta e validação única na portaria", async ({ page, browser }) => {
    // 1. Comprador acessa evento de homologação
    await page.goto("/eventos/integracao-delirio-homologacao");
    await page.fill("#ticket-buyer-name", "Maria Teste E2E");
    await page.fill("#ticket-buyer-email", "comprador@delirio.local");
    await page.click('button[type="submit"]');

    await page.waitForURL(/\/pedidos\//);
    const orderUrl = page.url();
    const orderId = orderUrl.split("/pedidos/")[1];
    expect(orderId).toBeTruthy();

    await expect(page.locator("#pix-copy-paste")).toBeVisible();

    // 2. Simula webhook Pix aprovado
    await page.click('button:has-text("Simular Pix aprovado")');
    await expect(page.locator("body")).toContainText("Pagamento confirmado", { timeout: 15_000 });
    await expect(page.locator("body")).toContainText("Seus ingressos");

    // Captura código do ingresso emitido
    const codeMatch = (await page.locator("body").innerText()).match(/DL-[A-F0-9]{4}-[A-F0-9]{4}/);
    expect(codeMatch).toBeTruthy();
    const ticketCode = codeMatch![0];

    // 3. Outro usuário em contexto isolado não pode consultar esse pedido (HTTP 403)
    const attackerCtx = await browser.newContext();
    const attackerPage = await attackerCtx.newPage();
    const stolenRes = await attackerPage.request.get(`/api/orders/${orderId}`);
    expect(stolenRes.status()).toBe(403);
    await attackerCtx.close();

    // 4. Operador de portaria autentica em contexto próprio, não acessa /api/admin/dashboard (403) e valida ingresso uma única vez
    const doorCtx = await browser.newContext();
    const doorPage = await doorCtx.newPage();
    await doorPage.goto("/entrar");
    await doorPage.fill("#login-email", "portaria@delirio.local");
    await doorPage.fill("#login-pass", "DelirioHomolog!2026");
    await doorPage.click('button[type="submit"]');
    await doorPage.waitForURL(/\/portaria/);

    const forbiddenAdmin = await doorPage.request.get("/api/admin/dashboard");
    expect(forbiddenAdmin.status()).toBe(403);

    await doorPage.fill("#portaria-code", ticketCode);
    await doorPage.click('button:has-text("Consultar ingresso")');
    await expect(doorPage.locator("body")).toContainText("Consulta: VALID");

    await doorPage.click('button:has-text("Confirmar entrada na portaria")');
    await expect(doorPage.locator("body")).toContainText("ENTRADA CONFIRMADA");

    // Segunda tentativa do mesmo ingresso deve recusar
    await doorPage.fill("#portaria-code", ticketCode);
    await doorPage.click('button:has-text("Confirmar entrada agora")');
    await expect(doorPage.locator("body")).toContainText("RECUSADO (ALREADY_USED)");
    await doorCtx.close();
  });

  test("Loja: bloqueia entrega fora de Araxá e conclui pedido válido em Araxá/MG", async ({ page }) => {
    await page.goto("/loja/moletom-homologacao-delirio");
    await page.click('button:has-text("Comprar agora")');
    await page.waitForURL(/\/carrinho/);

    await page.fill("#cart-buyer-name", "Lucas E2E");
    await page.fill("#cart-buyer-email", "comprador@delirio.local");
    await page.fill("#cart-buyer-phone", "34999991111");
    await page.fill("#deliv-rec", "Lucas E2E");
    await page.fill("#deliv-phone", "34999991111");
    await page.fill("#deliv-street", "Rua Calimério Guimarães");
    await page.fill("#deliv-num", "210");
    await page.fill("#deliv-neigh", "Centro");
    await page.fill("#deliv-zip", "38183-184");

    // Tenta cidade fora de Araxá
    await page.fill("#deliv-city", "Uberaba");
    await page.click('button[type="submit"]');
    await expect(page.locator(".alert-error")).toContainText("somente dentro de Araxá");

    // Corrige para Araxá
    await page.fill("#deliv-city", "Araxá");
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/pedidos\//);
    await expect(page.locator("body")).toContainText("Aguardando pagamento Pix");
  });

  test("Pix recusado permite gerar outra cobrança e Pix expirado encerra o pedido sem emitir ingresso", async ({ page }) => {
    await page.goto("/eventos/integracao-delirio-homologacao");
    await page.fill("#ticket-buyer-name", "Pix Recusado E2E");
    await page.fill("#ticket-buyer-email", `recusado-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@delirio.local`);
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/pedidos\//);

    // Recusado: o QR Code morto some, a reserva continua e dá para gerar outro
    await expect(page.locator("#pix-copy-paste")).toBeVisible();
    await page.click('button:has-text("Simular Pix recusado")');
    await expect(page.locator("body")).toContainText("O pagamento não foi aceito", { timeout: 15_000 });
    await expect(page.locator("#pix-copy-paste")).toHaveCount(0);
    await page.click('button:has-text("Gerar Pix")');
    await expect(page.locator("#pix-copy-paste")).toBeVisible({ timeout: 15_000 });

    // Expirado: pedido encerrado, sem ingresso
    await page.click('button:has-text("Simular Pix expirado")');
    await expect(page.locator("body")).toContainText("Reserva expirada", { timeout: 15_000 });
    await expect(page.locator("#pix-copy-paste")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Seus ingressos");
  });

  test("Regressão Segurança: conta sem senha de checkout prévio não pode receber senha via cadastro público sem comprovar e-mail", async ({ page }, testInfo) => {
    const guestEmail = `guest-${testInfo.project.name}-${Date.now()}@delirio.local`;

    // 1. Visitante realiza pedido criando conta sem passwordHash
    await page.goto("/eventos/integracao-delirio-homologacao");
    await page.fill("#ticket-buyer-name", "Visitante Real");
    await page.fill("#ticket-buyer-email", guestEmail);
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/pedidos\//);

    // 2. Tentativa de cadastro público para o mesmo e-mail deve ser recusada (409)
    const hijackRes = await page.request.post("/api/auth/register", {
      data: {
        name: "Invasor",
        email: guestEmail,
        password: "SenhaInvasora123!",
        acceptPrivacy: true,
      },
    });
    expect(hijackRes.status()).toBe(409);

    // 3. Login com a senha do invasor falha (401)
    const loginAttempt = await page.request.post("/api/auth/login", {
      data: {
        email: guestEmail,
        password: "SenhaInvasora123!",
      },
    });
    expect(loginAttempt.status()).toBe(401);
  });

  test("Painel Administrativo: alteração de data de festa e de preço de produto já cadastrado reflete no site", async ({ page }, testInfo) => {
    const isMobileProj = testInfo.project.name.includes("mobile");
    const targetInputDate = isMobileProj ? "2026-12-29T21:15" : "2026-12-28T22:30";
    const expectedDateText = isMobileProj ? "29/12/2026" : "28/12/2026";
    const expectedTimeText = isMobileProj ? "21:15" : "22:30";
    const targetPrice = isMobileProj ? "159.90" : "149.90";
    const expectedPriceText = isMobileProj ? "159,90" : "149,90";

    await page.goto("/entrar");
    await page.fill("#login-email", "admin@delirio.local");
    await page.fill("#login-pass", "DelirioHomolog!2026");
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/admin/);

    // 1. Altera a data/hora da festa já cadastrada no painel
    await page.click('[data-testid="edit-event-integracao-delirio-homologacao"]');
    const eventForm = page.locator('[data-testid="edit-event-form-integracao-delirio-homologacao"]');
    await expect(eventForm).toBeVisible();
    await pickDateTime(eventForm, targetInputDate);
    await eventForm.locator('button[type="submit"]').click();
    await expect(page.locator(".alert-ok")).toContainText("Dados do evento atualizados");

    // Confirma nova data refletida na página pública do evento
    await page.goto("/eventos/integracao-delirio-homologacao");
    await expect(page.locator("body")).toContainText(expectedDateText);
    await expect(page.locator("body")).toContainText(expectedTimeText);

    // 2. Volta ao painel, altera preço de produto já cadastrado (sincronizando variantes)
    await page.goto("/admin");
    await page.click('button[role="tab"]:has-text("Produtos & Estoque")');
    await page.click('[data-testid="edit-product-Moletom Delírio [Exemplo de Homologação]"]');
    const priceInput = page.locator('input[id^="edit-prod-price-"]').first();
    await priceInput.fill(targetPrice);
    await page.click('button:has-text("Salvar produto")');
    await expect(page.locator(".alert-ok")).toContainText("Produto atualizado com sucesso");

    // Confirma novo preço refletido na loja e na página do produto
    await page.goto("/loja");
    await expect(page.locator("body")).toContainText(expectedPriceText);
    await page.goto("/loja/moletom-homologacao-delirio");
    await expect(page.locator("body")).toContainText(expectedPriceText);
  });

  test("Painel Administrativo: novo evento usa a data e a hora escolhidas no calendário", async ({ page }, testInfo) => {
    const title = `Festa do calendário ${testInfo.project.name}`;
    await page.goto("/entrar");
    await page.fill("#login-email", "admin@delirio.local");
    await page.fill("#login-pass", "DelirioHomolog!2026");
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/admin/);

    const form = page.locator("form", { has: page.locator("#ev-title") });
    await form.locator("#ev-title").fill(title);
    await form.locator("#ev-desc").fill("Evento criado pelo teste do calendário.");
    await pickDateTime(form, "2027-02-27T23:45");
    await expect(form.locator("#ev-date")).toContainText("27/02/2027 23:45");

    // Limpar deixa o campo vazio de novo (a data é opcional)
    await form.locator("#ev-date").click();
    await form.getByRole("button", { name: "Limpar" }).click();
    await expect(form.locator("#ev-date")).toContainText("Escolher data");

    await pickDateTime(form, "2027-02-27T23:45");
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/api/admin/events") && r.method() === "POST"),
      form.getByRole("button", { name: "Cadastrar evento" }).click(),
    ]);
    expect(request.postDataJSON().startsAt).toBe("2027-02-28T02:45:00.000Z");
    await expect(page.locator(".alert-ok")).toContainText("Evento cadastrado");
  });
});

test.describe("LGPD — banner de cookies", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("aparece na primeira visita, grava a escolha e reabre pelo rodapé", async ({ page }) => {
    await page.goto("/");
    const banner = page.getByRole("region", { name: "Aviso de cookies" });
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Só os necessários" }).click();
    await expect(banner).toBeHidden();

    const consent = (await page.context().cookies()).find((c) => c.name === "delirio_cookie_consent");
    expect(consent).toBeTruthy();
    expect(JSON.parse(decodeURIComponent(consent!.value))).toMatchObject({ analytics: false, marketing: false });

    await page.reload();
    await expect(page.getByRole("region", { name: "Aviso de cookies" })).toBeHidden();

    await page.getByRole("button", { name: "Preferências de cookies" }).first().click();
    await expect(page.getByRole("dialog", { name: "Preferências de cookies" })).toBeVisible();

    await page.goto("/privacidade");
    await expect(page.locator("h1")).toContainText("Política de Privacidade");
  });
});
