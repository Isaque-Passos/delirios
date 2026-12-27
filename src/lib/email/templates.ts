function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Monta as versões texto e HTML do mesmo e-mail, com um botão de ação. */
export function renderEmail(content: {
  heading: string;
  paragraphs: string[];
  action: { label: string; url: string };
  footnote?: string;
}): { text: string; html: string } {
  const { heading, paragraphs, action, footnote } = content;

  const text = [...paragraphs, `${action.label}:\n${action.url}`, ...(footnote ? [footnote] : [])].join("\n\n");

  const url = escapeHtml(action.url);
  const p = (value: string, style = "margin:0 0 16px;font-size:16px;line-height:1.5") =>
    `<p style="${style}">${escapeHtml(value)}</p>`;
  const small = "margin:16px 0 0;font-size:13px;line-height:1.5;color:#666666";

  const html = `<!doctype html>
<html lang="pt-BR">
<body style="margin:0;padding:24px;background:#f4f4f4;color:#111111;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:32px;background:#ffffff">
<h1 style="margin:0 0 16px;font-size:22px">${escapeHtml(heading)}</h1>
${paragraphs.map((value) => p(value)).join("\n")}
<p style="margin:24px 0"><a href="${url}" style="display:inline-block;padding:14px 24px;background:#111111;color:#ffffff;text-decoration:none;font-weight:bold">${escapeHtml(action.label)}</a></p>
<p style="${small}">Se o botão não funcionar, copie este endereço no navegador:<br><a href="${url}" style="color:#666666;word-break:break-all">${url}</a></p>
${footnote ? p(footnote, small) : ""}
</div>
</body>
</html>`;

  return { text, html };
}
