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

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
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
