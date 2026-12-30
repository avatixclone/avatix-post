import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { DashboardSnapshot } from '../types';
import { apiRequest, setAuthToken } from '../lib/api';
import { BrandMark } from './BrandMark';

interface AuthModalProps {
  mode: 'login' | 'register';
  onClose: () => void;
  onModeChange: (mode: 'login' | 'register') => void;
  onSuccess: (dashboard: DashboardSnapshot) => void;
  onNavigateLegal: (path: '/privacidade' | '/termos' | '/exclusao-de-dados') => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  mode,
  onClose,
  onModeChange,
  onSuccess,
  onNavigateLegal,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [lgpdConsent, setLgpdConsent] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleGoogleLogin = async () => {
    setError('');
    setLoading(true);
    try {
      const oauthRes = await apiRequest<{
        configured: boolean;
        url?: string;
        redirectUri: string;
        reason?: string;
      }>('/api/auth/google/url');

      if (!oauthRes.configured || !oauthRes.url) {
        setError(
          oauthRes.reason ||
            `Login com Google aguarda GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no servidor (callback: ${oauthRes.redirectUri}). Enquanto isso, entre ou crie conta por e-mail abaixo.`,
        );
        setLoading(false);
        return;
      }

      const popup = window.open(oauthRes.url, 'avatix_google_login', 'width=520,height=660');
      if (!popup) {
        setError('O navegador bloqueou a janela do Google. Libere pop-ups e tente novamente.');
        setLoading(false);
        return;
      }

      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        window.clearInterval(timer);
      };

      const onMessage = async (event: MessageEvent) => {
        if (event.origin !== window.location.origin || event.source !== popup) return;
        if (event.data?.type === 'OAUTH_LOGIN_SUCCESS') {
          cleanup();
          if (typeof event.data?.token === 'string' && event.data.token) {
            setAuthToken(event.data.token);
          }
          try {
            const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
            onSuccess(snap);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Falha ao carregar conta após login Google.');
            setLoading(false);
          }
        } else if (event.data?.type === 'OAUTH_LOGIN_ERROR') {
          cleanup();
          setError(String(event.data?.message || 'Falha ao entrar com Google.'));
          setLoading(false);
        }
      };

      window.addEventListener('message', onMessage);
      const timer = window.setInterval(() => {
        if (popup.closed) {
          cleanup();
          setLoading(false);
        }
      }, 600);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao iniciar login com Google.');
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload =
        mode === 'register' ? { name, email, password, lgpdConsent } : { email, password };
      const res = await apiRequest<{ token: string; dashboard: DashboardSnapshot }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAuthToken(res.token);
      onSuccess(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B24]/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-[#E4DFEE] bg-white p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <BrandMark className="mb-3" />
            <h2 className="text-2xl font-bold tracking-tight text-[#140B24]">
              {mode === 'register' ? 'Criar conta gratuita' : 'Entrar no Avatix Post'}
            </h2>
            <p className="mt-1 text-sm text-[#584E6E]">
              {mode === 'register'
                ? '1 conta vinculada e 10 posts agendados por mês. Sem cartão.'
                : 'Acesse sua fila, calendário e contas vinculadas.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar modal"
            className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-[#584E6E] hover:bg-[#F4F2F8]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGoogleLogin()}
            className="flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl border border-[#E4DFEE] bg-white px-4 py-2.5 text-sm font-semibold text-[#140B24] transition-colors hover:bg-[#F4F2F8] disabled:opacity-60"
          >
            <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            <span>Entrar com Google</span>
          </button>

          <div className="my-4 flex items-center gap-3 text-xs text-[#584E6E]">
            <span className="h-px flex-1 bg-[#E4DFEE]" />
            <span>ou use seu e-mail</span>
            <span className="h-px flex-1 bg-[#E4DFEE]" />
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-sm font-semibold text-[#1B1429]">
                Seu nome ou nome da marca
              </label>
              <input
                id="auth-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Studio Bela Vista"
                className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-4 py-3 text-base text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-sm font-semibold text-[#1B1429]">
              E-mail
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="voce@suaempresa.com.br"
              className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-4 py-3 text-base text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-sm font-semibold text-[#1B1429]">
              Senha do Avatix Post
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={8}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mínimo 8 caracteres"
              className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-4 py-3 text-base text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
            />
            <p className="mt-1 text-xs text-[#584E6E]">
              Nunca pedimos a senha das suas redes sociais — a conexão é apenas via OAuth oficial.
            </p>
          </div>

          {mode === 'register' && (
            <label className="flex cursor-pointer items-start gap-3 pt-1 text-xs leading-relaxed text-[#584E6E]">
              <input
                type="checkbox"
                checked={lgpdConsent}
                onChange={(e) => setLgpdConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#E4DFEE] accent-[#5B21B6]"
              />
              <span>
                Concordo com os{' '}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateLegal('/termos');
                  }}
                  className="font-semibold text-[#5B21B6] underline"
                >
                  Termos de Uso
                </button>{' '}
                e com a{' '}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateLegal('/privacidade');
                  }}
                  className="font-semibold text-[#5B21B6] underline"
                >
                  Política de Privacidade (LGPD)
                </button>
                .
              </span>
            </label>
          )}

          {error && (
            <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[48px] rounded-xl bg-[#A3E635] px-5 py-3 text-base font-bold text-[#140B24] transition-colors hover:bg-[#84CC16] disabled:opacity-60"
          >
            {loading
              ? 'Processando...'
              : mode === 'register'
                ? 'Criar conta demo grátis'
                : 'Entrar'}
          </button>
        </form>

        <div className="mt-5 border-t border-[#E4DFEE] pt-4 text-center text-sm text-[#584E6E]">
          {mode === 'register' ? (
            <>
              Já tem conta?{' '}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  onModeChange('login');
                }}
                className="font-semibold text-[#5B21B6] hover:underline"
              >
                Entrar agora
              </button>
            </>
          ) : (
            <>
              Ainda não tem conta?{' '}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  onModeChange('register');
                }}
                className="font-semibold text-[#5B21B6] hover:underline"
              >
                Começar grátis sem cartão
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
