import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { Check, Copy, ExternalLink, X } from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';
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
  const [unauthorizedHost, setUnauthorizedHost] = useState('');
  const [copiedHost, setCopiedHost] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleCopyHost = async () => {
    if (!unauthorizedHost) return;
    try {
      await navigator.clipboard.writeText(unauthorizedHost);
      setCopiedHost(true);
      window.setTimeout(() => setCopiedHost(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleGoogleLogin = async () => {
    setError('');
    setUnauthorizedHost('');
    if (mode === 'register' && !lgpdConsent) {
      setError('É necessário aceitar os Termos de Uso e a Política de Privacidade (LGPD).');
      return;
    }
    setLoading(true);
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      const idToken = await credential.user.getIdToken();
      setAuthToken(null);
      const snap = await apiRequest<DashboardSnapshot>('/api/dashboard', {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      onSuccess(snap);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/unauthorized-domain') {
        const host = window.location.hostname;
        setUnauthorizedHost(host);
        setError(
          `O domínio "${host}" precisa ser liberado no Firebase Auth para o login com Google funcionar aqui.`,
        );
      } else if (code === 'auth/popup-blocked') {
        setError('O navegador bloqueou a janela do Google. Libere pop-ups e tente novamente.');
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Login com Google cancelado.');
      } else {
        setError(err instanceof Error ? err.message : 'Erro ao entrar com Google.');
      }
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setUnauthorizedHost('');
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
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#140B24]/70 p-2 sm:p-4 backdrop-blur-sm">
      <div className="my-auto max-h-[95vh] w-full max-w-[420px] overflow-y-auto rounded-2xl border border-[#E4DFEE] bg-white p-4 sm:p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <BrandMark className="mb-1.5" />
            <h2 className="text-xl font-bold tracking-tight text-[#140B24]">
              {mode === 'register' ? 'Criar conta gratuita' : 'Entrar no Avatix Post'}
            </h2>
            <p className="mt-0.5 text-xs text-[#584E6E]">
              {mode === 'register'
                ? '1 conta vinculada e 10 posts/mês grátis. Sem cartão.'
                : 'Acesse sua fila, calendário e contas vinculadas.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar modal"
            className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#584E6E] hover:bg-[#F4F2F8]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-3">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGoogleLogin()}
            className="flex min-h-[42px] w-full items-center justify-center gap-2.5 rounded-xl border border-[#E4DFEE] bg-white px-4 py-2 text-sm font-semibold text-[#140B24] transition-colors hover:bg-[#F4F2F8] disabled:opacity-60"
          >
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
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

          <div className="my-2.5 flex items-center gap-3 text-[11px] text-[#584E6E]">
            <span className="h-px flex-1 bg-[#E4DFEE]" />
            <span>ou use seu e-mail</span>
            <span className="h-px flex-1 bg-[#E4DFEE]" />
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-semibold text-[#1B1429]">
                Seu nome ou nome da marca
              </label>
              <input
                id="auth-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Studio Bela Vista"
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-sm text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-semibold text-[#1B1429]">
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
              className="mt-1 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-sm text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-semibold text-[#1B1429]">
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
              className="mt-1 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-sm text-[#1B1429] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
            />
            <p className="mt-1 text-[11px] leading-snug text-[#584E6E]">
              Nunca pedimos a senha das suas redes sociais — a conexão é apenas via OAuth oficial.
            </p>
          </div>

          {mode === 'register' && (
            <label className="flex cursor-pointer items-start gap-2.5 pt-0.5 text-[11px] leading-snug text-[#584E6E]">
              <input
                type="checkbox"
                checked={lgpdConsent}
                onChange={(e) => setLgpdConsent(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-[#E4DFEE] accent-[#5B21B6]"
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
            <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
              <p>{error}</p>
              {unauthorizedHost && (
                <div className="mt-2.5 space-y-2 border-t border-red-200 pt-2.5 text-xs font-normal text-red-900">
                  <p>
                    No Firebase Console, abra{' '}
                    <strong>Authentication → Settings → Authorized domains</strong>, clique em{' '}
                    <strong>Add domain</strong> e adicione{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono font-semibold">
                      {unauthorizedHost}
                    </code>
                    .
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyHost()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-100"
                    >
                      {copiedHost ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedHost ? 'Domínio copiado!' : `Copiar ${unauthorizedHost}`}
                    </button>
                    <a
                      href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#5B21B6] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#4C1D95]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Abrir Firebase Auth
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[42px] rounded-xl bg-[#A3E635] px-4 py-2 text-sm font-bold text-[#140B24] transition-colors hover:bg-[#84CC16] disabled:opacity-60"
          >
            {loading
              ? 'Processando...'
              : mode === 'register'
                ? 'Criar conta demo grátis'
                : 'Entrar'}
          </button>
        </form>

        <div className="mt-3 border-t border-[#E4DFEE] pt-2.5 text-center text-xs text-[#584E6E]">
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
