import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { BrandMark } from './BrandMark';

export type LegalPageType = 'privacidade' | 'termos' | 'exclusao-de-dados';

interface LegalPageProps {
  type: LegalPageType;
  onBack: () => void;
  onNavigate?: (path: '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => void;
}

export const LegalPage: React.FC<LegalPageProps> = ({ type, onBack, onNavigate }) => {
  const title =
    type === 'privacidade'
      ? 'Política de Privacidade (LGPD)'
      : type === 'termos'
        ? 'Termos de Uso — Avatix Post'
        : 'Exclusão de Dados — Avatix Post';

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#1B1429]">
      <header className="border-b border-[#E4DFEE] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-5 py-4">
          <BrandMark />
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
          >
            <ArrowLeft className="h-4 w-4" />
            Voltar ao início
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-5 py-12">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#140B24] sm:text-4xl">
          {title}
        </h1>
        <p className="mt-2 text-sm text-[#584E6E]">
          Domínio oficial: post.avatix.com.br · Contato: comercial@avatix.com.br · Atualizado em 29/12/2026
        </p>

        <div className="mt-8 space-y-6 text-base leading-relaxed text-[#1B1429]">
          {type === 'exclusao-de-dados' && (
            <>
              <section className="rounded-2xl border border-[#D8CEF0] bg-[#F4F2F8] p-5">
                <h2 className="text-lg font-bold text-[#140B24]">
                  Como excluir seus dados do Avatix Post (Meta, TikTok, Google e LinkedIn)
                </h2>
                <p className="mt-2 text-sm text-[#584E6E]">
                  Você tem controle total para remover sua conta, revogar permissões de redes sociais
                  e apagar mídias e histórico a qualquer momento — tanto dentro do aplicativo quanto por
                  e-mail. Esta página atende às exigências de exclusão de dados da Meta, TikTok, Google e LGPD.
                </p>
              </section>

              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">1. Exclusão imediata pelo aplicativo</h2>
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-[#584E6E]">
                  <li>Entre na sua conta em <strong>post.avatix.com.br</strong>.</li>
                  <li>
                    Para <strong>revogar uma rede social</strong> sem apagar a conta: abra a aba{' '}
                    <strong>Contas</strong> e toque em <strong>Desvincular</strong>. O token OAuth
                    criptografado é destruído imediatamente.
                  </li>
                  <li>
                    Para <strong>apagar mídias específicas</strong>: abra a aba <strong>Upload</strong>{' '}
                    e toque no ícone de lixeira.
                  </li>
                  <li>
                    Para <strong>excluir conta, histórico e todos os dados</strong>: abra a aba{' '}
                    <strong>Plano</strong> e clique em <strong>Excluir conta e dados</strong> &rarr;{' '}
                    <strong>Confirmar exclusão definitiva</strong>.
                  </li>
                </ol>
              </section>

              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">2. O que é excluído</h2>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-[#584E6E]">
                  <li>
                    <strong>Conta Avatix Post:</strong> nome, e-mail, hash de senha e preferências.
                  </li>
                  <li>
                    <strong>Contas vinculadas:</strong> todos os tokens OAuth (access e refresh)
                    armazenados com criptografia AES-256-GCM são removidos imediatamente.
                  </li>
                  <li>
                    <strong>Mídias aguardando postagem e miniaturas:</strong> as pastas isoladas do
                    cliente no servidor são removidas por completo. (Arquivos já publicados no
                    Instagram/Facebook/Threads/TikTok/YouTube/LinkedIn permanecem nessas redes e
                    devem ser removidos diretamente por você na respectiva plataforma.)
                  </li>
                  <li>
                    <strong>Google Drive:</strong> nunca apagamos arquivos do seu Google Drive sem
                    você marcar explicitamente essa opção. Você também pode revogar o acesso em{' '}
                    <em>myaccount.google.com/permissions</em>.
                  </li>
                  <li>
                    <strong>Histórico e agendamentos:</strong> posts agendados, legendas, hashtags e
                    registros de erro são apagados. Registros fiscais mínimos de pagamentos pagos
                    são mantidos apenas pelo prazo legal exigido pela legislação brasileira.
                  </li>
                </ul>
              </section>

              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">3. Solicitação por e-mail e prazo</h2>
                <p className="mt-2 text-[#584E6E]">
                  Se não conseguir acessar sua conta, envie um e-mail para{' '}
                  <a
                    href="mailto:comercial@avatix.com.br?subject=Exclus%C3%A3o%20de%20dados%20-%20Avatix%20Post"
                    className="font-semibold text-[#5B21B6] underline"
                  >
                    comercial@avatix.com.br
                  </a>{' '}
                  com o assunto <strong>&ldquo;Exclusão de dados — Avatix Post&rdquo;</strong> a partir do
                  mesmo endereço cadastrado.
                </p>
                <p className="mt-2 text-[#584E6E]">
                  <strong>Prazo:</strong> imediato quando feito pelo próprio aplicativo; até{' '}
                  <strong>5 dias úteis</strong> (respeitando o limite legal da LGPD) quando solicitado
                  por e-mail, com envio de confirmação após a remoção.
                </p>
              </section>

              <section>
                <h2 className="text-xl font-bold text-[#140B24]">4. Revogar acesso direto nas redes</h2>
                <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[#584E6E]">
                  <li>Facebook / Instagram / Threads: Configurações &rarr; Apps e sites.</li>
                  <li>TikTok: Perfil &rarr; Segurança e permissões &rarr; Gerenciar permissões de apps.</li>
                  <li>Google / YouTube / Drive: myaccount.google.com/permissions.</li>
                  <li>LinkedIn: Configurações &rarr; Privacidade de dados &rarr; Serviços permitidos.</li>
                </ul>
              </section>
            </>
          )}

          {type === 'privacidade' && (
            <>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">1. Dados coletados e finalidade</h2>
                <p className="mt-2 text-[#584E6E]">
                  Coletamos apenas seu nome, e-mail, senha protegida com hash criptográfico (scrypt) e os
                  registros necessários para agendar suas publicações. Nunca solicitamos nem armazenamos
                  senhas de redes sociais.
                </p>
              </section>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">2. Tokens OAuth criptografados</h2>
                <p className="mt-2 text-[#584E6E]">
                  Os tokens de acesso concedidos via OAuth oficial (Meta, TikTok, Google e LinkedIn)
                  ficam isolados no servidor com criptografia AES-256-GCM. Nem mesmo a equipe
                  administrativa do Avatix Post consegue visualizar seus tokens ou senhas.
                </p>
              </section>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">3. Exclusão automática de mídia</h2>
                <p className="mt-2 text-[#584E6E]">
                  Fotos e vídeos aguardando postagem ficam em pasta isolada por cliente e criptografada.
                  Assim que a publicação é confirmada com sucesso, o arquivo original é excluído
                  automaticamente do servidor. Apenas uma miniatura leve, a legenda, a data e o link
                  público permanecem no histórico.
                </p>
              </section>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">4. Google Drive</h2>
                <p className="mt-2 text-[#584E6E]">
                  Quando você importa mídias do seu Google Drive, apenas a cópia temporária do servidor
                  do Avatix Post é apagada após a publicação. Seus arquivos originais no Google Drive
                  nunca são excluídos, salvo se você marcar explicitamente essa opção.
                </p>
              </section>
              <section>
                <h2 className="text-xl font-bold text-[#140B24]">5. Seus direitos (LGPD)</h2>
                <p className="mt-2 text-[#584E6E]">
                  Dentro da aba <strong>Plano</strong> do aplicativo, você pode exportar todos os seus
                  dados em JSON, revogar contas vinculadas ou excluir definitivamente sua conta. Veja o
                  guia completo em{' '}
                  <button
                    type="button"
                    onClick={() => onNavigate?.('/exclusao-de-dados')}
                    className="font-semibold text-[#5B21B6] underline"
                  >
                    /exclusao-de-dados
                  </button>
                  . Encarregado: comercial@avatix.com.br.
                </p>
              </section>
            </>
          )}

          {type === 'termos' && (
            <>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">1. Escopo do serviço</h2>
                <p className="mt-2 text-[#584E6E]">
                  O Avatix Post é um agendador de publicações em lote para contas pertencentes ao
                  próprio usuário ou formalmente autorizadas via OAuth oficial. Não realizamos ações
                  automatizadas de seguir, curtir, comentar ou enviar mensagens em massa. WhatsApp e
                  Status do WhatsApp estão fora do escopo e permanecem manuais.
                </p>
              </section>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">2. Autorização prévia e limites das redes</h2>
                <p className="mt-2 text-[#584E6E]">
                  Nenhum conteúdo é publicado sem agendamento confirmado pelo dono da conta. Respeitamos
                  os limites diários impostos pela Meta, TikTok, Google e LinkedIn; se uma plataforma
                  limitar temporariamente os envios, o agendamento pausa e avisa você sem tentar burlar
                  regras.
                </p>
              </section>
              <section className="border-b border-[#E4DFEE] pb-6">
                <h2 className="text-xl font-bold text-[#140B24]">3. Modo demonstração e aprovação de apps</h2>
                <p className="mt-2 text-[#584E6E]">
                  A publicação real em nome de clientes depende da aprovação oficial de aplicativo junto
                  à Meta (Instagram, Facebook e Threads), TikTok, Google (YouTube e Drive) e LinkedIn.
                  Enquanto essas credenciais de produção não estiverem ativas, o aplicativo opera em modo
                  demonstração transparente e nunca finge publicação real.
                </p>
              </section>
              <section>
                <h2 className="text-xl font-bold text-[#140B24]">4. Planos, renovação e cancelamento</h2>
                <p className="mt-2 text-[#584E6E]">
                  A conta demo gratuita não exige cartão. Planos pagos mensais são cobrados via Asaas
                  (Pix ou cartão). Ao cancelar a assinatura, você mantém acesso completo até o fim do
                  ciclo já pago, e os dados da sua conta permanecem preservados.
                </p>
              </section>
            </>
          )}
        </div>

        <nav className="mt-10 flex flex-wrap gap-5 border-t border-[#E4DFEE] pt-6 text-sm font-medium text-[#584E6E]">
          <button
            type="button"
            onClick={() => onNavigate?.('/privacidade')}
            className="hover:text-[#5B21B6] hover:underline"
          >
            Política de Privacidade
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('/termos')}
            className="hover:text-[#5B21B6] hover:underline"
          >
            Termos de Uso
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('/exclusao-de-dados')}
            className="hover:text-[#5B21B6] hover:underline"
          >
            Exclusão de Dados
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.('/mcp')}
            className="hover:text-[#5B21B6] hover:underline"
          >
            Servidor MCP
          </button>
        </nav>
      </main>
    </div>
  );
};
