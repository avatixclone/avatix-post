export function buildEmailHtml(params: {
  title: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): string {
  const baseUrl = (process.env.APP_URL || 'https://post.avatix.com.br').replace(/\/+$/, '');
  const logoUrl = `${baseUrl}/logo-avatix-post.webp`;
  const ctaBlock =
    params.ctaLabel && params.ctaUrl
      ? `<p style="margin:24px 0 0">
          <a href="${params.ctaUrl}" style="display:inline-block;background:#A3E635;color:#140B24;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px;font-size:15px;">
            ${params.ctaLabel}
          </a>
        </p>`
      : '';

  return `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:24px;background:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1B1429;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E4DFEE;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;border-bottom:1px solid #E4DFEE;">
          <img src="${logoUrl}" alt="Avatix Post" height="36" style="display:block;height:36px;width:auto;" />
        </td>
      </tr>
      <tr>
        <td style="padding:28px;">
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#140B24;">${params.title}</h1>
          <div style="font-size:15px;line-height:1.6;color:#584E6E;">${params.bodyHtml}</div>
          ${ctaBlock}
        </td>
      </tr>
      <tr>
        <td style="padding:18px 28px;background:#F4F2F8;font-size:12px;line-height:1.5;color:#584E6E;">
          Avatix Post · <a href="${baseUrl}/privacidade" style="color:#5B21B6;">Privacidade</a> ·
          <a href="${baseUrl}/termos" style="color:#5B21B6;">Termos</a> ·
          <a href="${baseUrl}/exclusao-de-dados" style="color:#5B21B6;">Exclusão de dados</a><br />
          Dúvidas: comercial@avatix.com.br
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
