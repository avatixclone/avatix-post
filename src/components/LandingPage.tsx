import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Lock, Megaphone, ShieldCheck } from 'lucide-react';
import { PROVIDER_META, type AdsAddonConfig, type Plan, type SocialProvider } from '../types';
import { apiRequest, formatCurrencyBRL } from '../lib/api';
import { BrandMark, PWAInstallButton } from './BrandMark';

interface LandingPageProps {
  plans: Plan[];
  onOpenAuth: (mode: 'login' | 'register') => void;
  onNavigateLegal: (path: '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => void;
}

const SUPPORTED_NETWORKS: SocialProvider[] = [
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'youtube',
  'linkedin',
];

export const LandingPage: React.FC<LandingPageProps> = ({
  plans,
  onOpenAuth,
  onNavigateLegal,
}) => {
  const [adsAddon, setAdsAddon] = useState<AdsAddonConfig | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ addonConfig: AdsAddonConfig }>('/api/ads/config')
      .then((res) => {
        if (active && res.addonConfig?.enabled) setAdsAddon(res.addonConfig);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#1B1429]">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#E4DFEE] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-5 py-3.5 sm:px-6">
          <a
            href="#inicio"
            className="whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            <BrandMark />
          </a>

          <nav
            aria-label="Navegação principal"
            className="hidden items-center gap-7 text-sm font-medium text-[#584E6E] md:flex"
          >
            <a href="#como-funciona" className="whitespace-nowrap shrink-0 hover:text-[#140B24] transition-colors">
              Como funciona
            </a>
            <a href="#redes" className="whitespace-nowrap shrink-0 hover:text-[#140B24] transition-colors">
              Redes
            </a>
            <a href="#planos" className="whitespace-nowrap shrink-0 hover:text-[#140B24] transition-colors">
              Planos
            </a>
            <a href="#seguranca" className="whitespace-nowrap shrink-0 hover:text-[#140B24] transition-colors">
              Segurança
            </a>
            <button
              type="button"
              onClick={() => onNavigateLegal('/mcp')}
              className="whitespace-nowrap shrink-0 hover:text-[#5B21B6] transition-colors"
            >
              MCP (Muse)
            </button>
          </nav>

          <button
            type="button"
            onClick={() => onOpenAuth('register')}
            className="min-h-[44px] rounded-lg bg-[#5B21B6] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#4C1D95] whitespace-nowrap shrink-0"
          >
            Testar grátis
          </button>
        </div>
      </header>

      <main id="inicio">
        {/* Hero Split */}
        <section className="mx-auto max-w-6xl px-5 pt-10 pb-12 sm:px-6 lg:pt-14 lg:pb-16">
          <div className="grid items-stretch gap-8 lg:grid-cols-12 lg:gap-10">
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-sm font-semibold text-[#5B21B6]">
                post.avatix.com.br · Para profissionais e pequenas empresas
              </p>
              <h1
                className="mt-3 text-[clamp(2.25rem,4.4vw,3.65rem)] font-extrabold leading-[1.08] tracking-tight text-[#140B24]"
                style={{ textWrap: 'balance' }}
              >
                Suba 30 dias de conteúdo de uma vez e esqueça a correria diária.
              </h1>
              <p className="mt-5 max-w-xl text-lg leading-relaxed text-[#584E6E]">
                Vincule suas contas via OAuth oficial, envie até 100 fotos e vídeos em lote,
                agende tudo com poucos cliques e deixe o servidor apagar os arquivos originais
                sozinho após cada postagem.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-[#A3E635] px-6 py-3 text-base font-bold text-[#140B24] transition-colors hover:bg-[#84CC16] whitespace-nowrap shrink-0"
                >
                  Começar grátis sem cartão
                  <ArrowRight className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-xl border border-[#E4DFEE] bg-white px-5 py-3 text-base font-semibold text-[#140B24] transition-colors hover:bg-[#F4F2F8] whitespace-nowrap shrink-0"
                >
                  Já tenho conta
                </button>
                <PWAInstallButton />
              </div>

              <p className="mt-5 text-sm text-[#584E6E]">
                Demo gratuita: 1 conta vinculada · 10 posts agendados · sem pedir senha da sua rede.
              </p>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[280px] overflow-hidden rounded-2xl bg-[#140B24]">
                <img
                  src="/src/assets/images/avatix_hero_studio_1798568840126.jpg"
                  alt="Mesa de trabalho criativa com tablet exibindo calendário mensal de publicações, celular, café e caderno roxo"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover lg:h-full"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#140B24]/90 via-[#140B24]/45 to-transparent p-6 text-white">
                  <p className="text-sm font-medium text-[#A3E635]">Limpeza automática pós-post</p>
                  <p className="mt-1 text-base font-semibold">
                    Arquivo original excluído após publicar. Só miniatura leve, legenda e link ficam no histórico.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 4-Column Summary Strip below Hero */}
          <div className="mt-10 grid grid-cols-2 gap-6 border-y border-[#E4DFEE] py-6 sm:grid-cols-4">
            <div>
              <p className="font-mono text-2xl font-bold text-[#140B24] tabular-nums">100</p>
              <p className="mt-1 text-sm text-[#584E6E]">fotos ou vídeos por envio em lote</p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-[#140B24] tabular-nums">6 redes</p>
              <p className="mt-1 text-sm text-[#584E6E]">Instagram, Facebook, Threads, TikTok, YouTube e LinkedIn</p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-[#5B21B6] tabular-nums">1 clique</p>
              <p className="mt-1 text-sm text-[#584E6E]">preenche 1 post por dia às 8h por 30 dias</p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-[#140B24] tabular-nums">Zero</p>
              <p className="mt-1 text-sm text-[#584E6E]">senhas de redes sociais pedidas ou guardadas</p>
            </div>
          </div>
        </section>

        {/* How it works — Asymmetric visual rhythm */}
        <section id="como-funciona" className="mx-auto max-w-6xl px-5 py-14 sm:px-6">
          <div className="max-w-2xl">
            <h2 className="text-3xl font-extrabold tracking-tight text-[#140B24] sm:text-4xl">
              Três passos claros para organizar o mês inteiro
            </h2>
            <p className="mt-3 text-lg text-[#584E6E]">
              Projetado com letras grandes, alto contraste e poucos cliques para funcionar bem no celular ou no computador.
            </p>
          </div>

          <div className="mt-10 grid gap-8 lg:grid-cols-3">
            <article className="flex flex-col">
              <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-[#F4F2F8]">
                <img
                  src="/src/assets/images/sample_post_cafe_1798568840259.jpg"
                  alt="Café artesanal fotografado para post de pequena empresa"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <h3 className="mt-5 text-xl font-bold text-[#140B24]">
                01. Suba em lote ou importe do Drive
              </h3>
              <p className="mt-2 text-base leading-relaxed text-[#584E6E]">
                Arraste até 100 fotos e vídeos de uma vez, reorganize na grade e acompanhe o espaço usado.
                Se usar o Google Drive, seus arquivos originais continuam intactos por lá.
              </p>
            </article>

            <article className="flex flex-col">
              <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-[#F4F2F8]">
                <img
                  src="/src/assets/images/sample_post_produto_1798568841947.jpg"
                  alt="Produtos botânicos sobre pedra em estúdio para campanha mensal"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <h3 className="mt-5 text-xl font-bold text-[#140B24]">
                02. Agende e escreva legenda uma vez
              </h3>
              <p className="mt-2 text-base leading-relaxed text-[#584E6E]">
                Use o calendário mensal ou preencha automaticamente 1 post por dia às 8h. Aplique uma legenda
                geral, adapte por rede, salve grupos de hashtags e marque declaração de IA quando houver.
              </p>
            </article>

            <article className="flex flex-col">
              <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-[#F4F2F8]">
                <img
                  src="/src/assets/images/sample_post_estudio_1798568841896.jpg"
                  alt="Empreendedora fotografando peças artesanais no estúdio"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <h3 className="mt-5 text-xl font-bold text-[#140B24]">
                03. Publica sozinho e libera espaço
              </h3>
              <p className="mt-2 text-base leading-relaxed text-[#584E6E]">
                Se uma rede falhar temporariamente, tentamos de novo com espera sem perder o post.
                Publicou com sucesso? O arquivo pesado sai do servidor e fica só a miniatura e o link.
              </p>
            </article>
          </div>
        </section>

        {/* Supported Networks + Honest App Review Notice */}
        <section id="redes" className="bg-[#140B24] py-16 text-white">
          <div className="mx-auto max-w-6xl px-5 sm:px-6">
            <div className="grid gap-8 lg:grid-cols-12 lg:items-end">
              <div className="lg:col-span-7">
                <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
                  Redes conectadas apenas por OAuth oficial
                </h2>
                <p className="mt-3 text-lg text-[#D8CEF0]">
                  Transparência total: publicar em nome de clientes exige aprovação formal de aplicativo da Meta,
                  TikTok e Google. Enquanto essas aprovações não saem, você testa tudo no modo demonstração.
                </p>
              </div>
              <div className="lg:col-span-5 lg:text-right">
                <p className="text-sm text-[#A3E635]">
                  WhatsApp e Status ficam fora do escopo (uso manual).
                </p>
              </div>
            </div>

            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {SUPPORTED_NETWORKS.map((key) => {
                const net = PROVIDER_META[key];
                return (
                  <div
                    key={key}
                    className="rounded-2xl border border-white/15 bg-white/5 p-5"
                  >
                    <h3 className="text-lg font-bold text-white">{net.name}</h3>
                    <p className="mt-1.5 text-sm text-[#D8CEF0]">{net.approvalNote}</p>
                    <p className="mt-3 font-mono text-xs text-[#A3E635] tabular-nums">
                      Limite respeitado: até {net.rateLimitPerDay} posts/dia
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section id="planos" className="mx-auto max-w-6xl px-5 py-16 sm:px-6">
          <div className="max-w-2xl">
            <h2 className="text-3xl font-extrabold tracking-tight text-[#140B24] sm:text-4xl">
              Planos simples e limites honestos
            </h2>
            <p className="mt-3 text-lg text-[#584E6E]">
              Comece na demo gratuita sem cartão. Quando precisar de mais contas e volume mensal,
              assine via Asaas com Pix ou cartão.
            </p>
          </div>

          <div className="mt-10 grid gap-6 lg:grid-cols-3">
            {plans.map((plan) => {
              const isHighlighted = plan.id === 'pro';
              return (
                <div
                  key={plan.id}
                  className={`flex flex-col rounded-2xl p-6 sm:p-7 ${
                    isHighlighted
                      ? 'border-2 border-[#5B21B6] bg-white'
                      : 'border border-[#E4DFEE] bg-white'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-xl font-bold text-[#140B24]">{plan.name}</h3>
                    {isHighlighted && (
                      <span className="text-xs font-bold text-[#5B21B6]">Mais escolhido</span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-[#584E6E]">{plan.subtitle}</p>

                  <p className="mt-5 font-display text-4xl font-extrabold text-[#140B24] tabular-nums">
                    {plan.priceMonthlyCents === 0
                      ? 'R$ 0'
                      : formatCurrencyBRL(plan.priceMonthlyCents)}
                    {plan.priceMonthlyCents > 0 && (
                      <span className="text-base font-medium text-[#584E6E]">/mês</span>
                    )}
                  </p>

                  <p className="mt-3 border-b border-[#E4DFEE] pb-4 font-mono text-xs text-[#584E6E] tabular-nums">
                    {plan.maxAccounts} conta(s) · {plan.maxPostsPerMonth} posts/mês ·{' '}
                    {plan.maxStorageMb >= 1000
                      ? `${plan.maxStorageMb / 1000} GB`
                      : `${plan.maxStorageMb} MB`}
                  </p>

                  <ul className="mt-5 flex-1 space-y-3 text-sm text-[#1B1429]">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2.5">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#5B21B6]" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>

                  <button
                    type="button"
                    onClick={() => onOpenAuth('register')}
                    className={`mt-7 min-h-[48px] w-full rounded-xl px-4 py-3 text-sm font-bold transition-colors ${
                      isHighlighted
                        ? 'bg-[#A3E635] text-[#140B24] hover:bg-[#84CC16]'
                        : plan.isDemo
                          ? 'bg-[#5B21B6] text-white hover:bg-[#4C1D95]'
                          : 'border border-[#E4DFEE] bg-[#F4F2F8] text-[#140B24] hover:bg-[#E4DFEE]'
                    }`}
                  >
                    {plan.isDemo ? 'Começar demo gratuita' : `Testar e assinar ${plan.name}`}
                  </button>
                </div>
              );
            })}
          </div>

          {adsAddon && (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-6 rounded-2xl border-2 border-[#D8CEF0] bg-white p-6 sm:p-7">
              <div className="max-w-2xl">
                <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#5B21B6]">
                  <Megaphone className="h-4 w-4" /> Pacote opcional
                </p>
                <h3 className="mt-1 text-2xl font-extrabold text-[#140B24]">{adsAddon.name}</h3>
                <p className="mt-1 text-sm text-[#584E6E]">{adsAddon.subtitle}</p>
                <p className="mt-2 font-mono text-xs text-[#584E6E]">
                  Inclui {adsAddon.includedAdAccounts} contas de anúncio · Conta extra:{' '}
                  {formatCurrencyBRL(adsAddon.extraAdAccountCents)}/mês · Zero comissão sobre verba
                </p>
              </div>
              <div className="text-left sm:text-right">
                <p className="font-display text-3xl font-extrabold text-[#140B24] tabular-nums">
                  {adsAddon.billingActive
                    ? `${formatCurrencyBRL(adsAddon.priceMonthlyCents)}`
                    : 'Em breve'}
                  {adsAddon.billingActive && (
                    <span className="text-sm font-medium text-[#584E6E]">/mês</span>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="mt-3 min-h-[44px] rounded-xl bg-[#5B21B6] px-5 text-sm font-bold text-white hover:bg-[#4C1D95]"
                >
                  {adsAddon.billingActive ? 'Conhecer Pacote Anúncios' : 'Ver prévia gratuita'}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Security & Commitments */}
        <section id="seguranca" className="border-t border-[#E4DFEE] bg-[#F4F2F8] py-14">
          <div className="mx-auto grid max-w-6xl gap-8 px-5 sm:px-6 lg:grid-cols-2">
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#5B21B6] text-white">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-[#140B24]">
                  Arquivos isolados e tokens criptografados
                </h3>
                <p className="mt-1.5 text-base text-[#584E6E]">
                  Cada cliente possui diretório próprio no servidor. Tokens OAuth e mídias aguardando
                  postagem são protegidos com AES-256-GCM e nem o admin da Avatix enxerga senhas ou tokens.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#140B24] text-[#A3E635]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-[#140B24]">
                  Sem automações proibidas nem spam
                </h3>
                <p className="mt-1.5 text-base text-[#584E6E]">
                  O Avatix Post só publica o que você confirmou na fila. Não segue, não curte, não
                  comenta e não envia mensagens em massa. Respeitamos os limites de cada rede e LGPD completa.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4DFEE] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-col gap-1">
            <BrandMark />
            <p className="text-xs text-[#584E6E]">
              post.avatix.com.br · comercial@avatix.com.br
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-sm font-medium text-[#584E6E]">
            <button
              type="button"
              onClick={() => onNavigateLegal('/privacidade')}
              className="hover:text-[#5B21B6] hover:underline"
            >
              Privacidade (LGPD)
            </button>
            <button
              type="button"
              onClick={() => onNavigateLegal('/termos')}
              className="hover:text-[#5B21B6] hover:underline"
            >
              Termos de Uso
            </button>
            <button
              type="button"
              onClick={() => onNavigateLegal('/exclusao-de-dados')}
              className="hover:text-[#5B21B6] hover:underline"
            >
              Exclusão de dados
            </button>
            <button
              type="button"
              onClick={() => onNavigateLegal('/mcp')}
              className="hover:text-[#5B21B6] hover:underline"
            >
              Servidor MCP
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="hover:text-[#5B21B6] hover:underline"
            >
              Entrar
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
