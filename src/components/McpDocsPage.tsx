import React from 'react';
import { ArrowLeft, KeyRound, Lock, ShieldCheck, Terminal } from 'lucide-react';
import { BrandMark } from './BrandMark';

interface McpDocsPageProps {
  onBack: () => void;
  onOpenAuth?: (mode: 'login' | 'register') => void;
  onNavigate?: (path: '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => void;
}

const EXAMPLE_PROMPTS = [
  '“Agenda essas 8 fotos no Instagram do Dr. Leandro, 1 por dia às 8h.”',
  '“O que está agendado essa semana?”',
  '“Pausa o post de amanhã.”',
  '“Importa os 3 arquivos da pasta Campanha de Janeiro no Google Drive sem apagar de lá.”',
  '“Mostra o histórico dos últimos posts publicados e confirma se os arquivos originais já foram excluídos.”',
];

const TOOL_CATALOG = [
  { name: 'listar_contas', scope: 'Leitura', desc: 'Lista contas já vinculadas no Avatix Post (rede, @handle, status, modo demo/oauth e limite diário).' },
  { name: 'subir_midia', scope: 'Agendamento', desc: 'Recebe mídia em Base64 ou URL HTTPS assinada, gera miniatura, criptografa e informa espaço livre.' },
  { name: 'importar_drive', scope: 'Agendamento', desc: 'Lista pasta do Google Drive e importa itens selecionados sem apagar do Drive por padrão.' },
  { name: 'agendar_post', scope: 'Agendamento', desc: 'Agenda post com mídia, contas, data/horário (America/Sao_Paulo), legenda por rede e declaração de IA.' },
  { name: 'agendar_lote', scope: 'Agendamento', desc: 'Agenda até 30 mídias (1/dia às 8h ou regra escolhida) usando variáveis {{numero}}, {{total}} e {{data}}.' },
  { name: 'listar_fila', scope: 'Leitura', desc: 'Lista agendados, pausados, publicados e erros com filtro por conta e período.' },
  { name: 'pausar_post / retomar_post', scope: 'Agendamento', desc: 'Pausa um agendamento antes do horário ou retoma para a fila.' },
  { name: 'cancelar_post / duplicar_post', scope: 'Agendamento', desc: 'Cancela posts não publicados (com trava de confirmação em lote) ou duplica para outra data.' },
  { name: 'historico', scope: 'Leitura', desc: 'Retorna link público, miniatura, legenda, métricas básicas e confirmação da exclusão do original.' },
  { name: 'uso_plano', scope: 'Leitura', desc: 'Informa plano atual, posts usados/restantes no mês, contas, armazenamento e data de renovação.' },
  { name: 'publicar_agora', scope: 'Publicação imediata (desligada por padrão)', desc: 'Só funciona se ativada manualmente na chave MCP e com confirmação explícita.' },
];

export const McpDocsPage: React.FC<McpDocsPageProps> = ({
  onBack,
  onOpenAuth,
  onNavigate,
}) => {
  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#1B1429]">
      <header className="border-b border-[#E4DFEE] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4">
          <BrandMark />
          <div className="flex items-center gap-3">
            {onOpenAuth && (
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="min-h-[42px] rounded-xl bg-[#A3E635] px-4 py-2 text-sm font-bold text-[#140B24] hover:bg-[#84CC16]"
              >
                Criar conta grátis
              </button>
            )}
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-[#5B21B6] hover:bg-[#F4F2F8]"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-12">
        <p className="text-sm font-semibold text-[#5B21B6]">
          Servidor MCP Oficial · post.avatix.com.br/api/mcp
        </p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-[#140B24] sm:text-4xl">
          Avatix Post MCP para Muse e assistentes de IA
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-[#584E6E]">
          Conecte seu assistente de IA compatível com MCP às contas sociais que você já vinculou no Avatix
          Post. Peça agendamentos em português do Brasil sem nunca entregar senhas nem tokens das suas redes.
        </p>

        {/* Natural Language Examples */}
        <section className="mt-10 rounded-2xl border border-[#D8CEF0] bg-white p-6">
          <h2 className="flex items-center gap-2 text-xl font-bold text-[#140B24]">
            <Terminal className="h-5 w-5 text-[#5B21B6]" />
            Exemplos do que você pode pedir no Muse
          </h2>
          <ul className="mt-4 space-y-2.5 text-sm text-[#1B1429]">
            {EXAMPLE_PROMPTS.map((prompt) => (
              <li key={prompt} className="rounded-xl bg-[#F4F2F8] px-4 py-3 font-medium">
                {prompt}
              </li>
            ))}
          </ul>
        </section>

        {/* Mandatory Tools */}
        <section className="mt-10 rounded-2xl border border-[#E4DFEE] bg-white p-6">
          <h2 className="text-xl font-bold text-[#140B24]">Ferramentas expostas pelo servidor MCP</h2>
          <p className="mt-1 text-sm text-[#584E6E]">
            Transporte Streamable HTTP JSON-RPC 2.0 em <code className="font-mono text-[#5B21B6]">/api/mcp</code>.
          </p>
          <div className="mt-5 divide-y divide-[#E4DFEE]">
            {TOOL_CATALOG.map((tool) => (
              <div key={tool.name} className="grid gap-2 py-3.5 sm:grid-cols-12 sm:items-baseline">
                <code className="font-mono text-sm font-bold text-[#5B21B6] sm:col-span-4">
                  {tool.name}
                </code>
                <span className="text-xs font-semibold text-[#140B24] sm:col-span-3">
                  {tool.scope}
                </span>
                <p className="text-sm text-[#584E6E] sm:col-span-5">{tool.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Security, Limits & Key Revocation */}
        <section className="mt-10 grid gap-6 md:grid-cols-3">
          <article className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
            <Lock className="h-5 w-5 text-[#5B21B6]" />
            <h3 className="mt-3 text-base font-bold text-[#140B24]">Tokens nunca expostos</h3>
            <p className="mt-1.5 text-sm text-[#584E6E]">
              Senhas e tokens OAuth de Meta, TikTok, Google e LinkedIn jamais saem do servidor nem aparecem
              nas respostas MCP.
            </p>
          </article>

          <article className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
            <ShieldCheck className="h-5 w-5 text-[#15803D]" />
            <h3 className="mt-3 text-base font-bold text-[#140B24]">Limites iguais ao app</h3>
            <p className="mt-1.5 text-sm text-[#584E6E]">
              Cota mensal de posts em America/Sao_Paulo, espaço temporário e aprovação oficial das redes
              valem exatamente igual no MCP.
            </p>
          </article>

          <article className="rounded-2xl border border-[#E4DFEE] bg-white p-5">
            <KeyRound className="h-5 w-5 text-red-700" />
            <h3 className="mt-3 text-base font-bold text-[#140B24]">Como revogar uma chave</h3>
            <p className="mt-1.5 text-sm text-[#584E6E]">
              Entre em <strong>Configurações &rarr; Assistentes de IA (MCP)</strong> e clique em{' '}
              <strong>Revogar chave</strong>. O bloqueio vale no mesmo segundo.
            </p>
          </article>
        </section>

        <nav className="mt-12 flex flex-wrap gap-5 border-t border-[#E4DFEE] pt-6 text-sm font-medium text-[#584E6E]">
          <button type="button" onClick={() => onNavigate?.('/privacidade')} className="hover:text-[#5B21B6] hover:underline">
            Política de Privacidade
          </button>
          <button type="button" onClick={() => onNavigate?.('/termos')} className="hover:text-[#5B21B6] hover:underline">
            Termos de Uso
          </button>
          <button type="button" onClick={() => onNavigate?.('/exclusao-de-dados')} className="hover:text-[#5B21B6] hover:underline">
            Exclusão de Dados
          </button>
        </nav>
      </main>
    </div>
  );
};
