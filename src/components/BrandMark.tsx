import React, { useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../lib/usePWAInstall';

export const BrandSymbolFallback: React.FC<{ className?: string }> = ({ className = 'h-8 w-8' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 64 64"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <rect width="64" height="64" rx="14" fill="#140B24" />
    <rect x="6" y="8" width="52" height="50" rx="10" fill="#5B21B6" />
    <rect x="14" y="14" width="36" height="8" rx="4" fill="#A3E635" />
    <path
      d="M21 40L32 27L43 40"
      stroke="#A3E635"
      strokeWidth="5.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M32 28V47" stroke="#FAFAFA" strokeWidth="4.6" strokeLinecap="round" />
  </svg>
);

export const BrandMark: React.FC<{ inverted?: boolean; symbolOnly?: boolean; className?: string }> = ({
  inverted = false,
  symbolOnly = false,
  className = '',
}) => {
  const [logoMissing, setLogoMissing] = useState(false);

  if (symbolOnly) {
    return (
      <span className={`inline-flex items-center justify-center shrink-0 ${className}`}>
        {!logoMissing ? (
          <img
            src="/logo-avatix-post.webp"
            alt="Avatix Post"
            referrerPolicy="no-referrer"
            onError={() => setLogoMissing(true)}
            className="h-9 w-9 rounded-lg object-contain"
          />
        ) : (
          <BrandSymbolFallback className="h-9 w-9" />
        )}
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 ${className}`}>
      {!logoMissing ? (
        <img
          src="/logo-avatix-post.webp"
          alt="Avatix Post"
          referrerPolicy="no-referrer"
          onError={() => setLogoMissing(true)}
          className={`h-9 w-auto max-w-[170px] object-contain ${
            inverted ? 'rounded-md bg-white/95 px-2 py-1' : ''
          }`}
        />
      ) : (
        <>
          <BrandSymbolFallback className="h-8 w-8 shrink-0" />
          <span
            className={`font-display text-lg font-extrabold tracking-tight ${
              inverted ? 'text-white' : 'text-[#140B24]'
            }`}
          >
            AVATIX <span className={inverted ? 'text-[#A3E635]' : 'text-[#5B21B6]'}>Post</span>
          </span>
        </>
      )}
    </span>
  );
};

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center justify-center gap-2 rounded-lg bg-[#A3E635] font-semibold text-[#140B24] transition-colors hover:bg-[#84CC16] whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-3 text-sm' : 'px-4 py-2 text-sm'
        }`}
      >
        <Download className="h-4 w-4" />
        Instalar app
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#E4DFEE] bg-white px-3 py-2 text-sm font-semibold text-[#140B24] transition-colors hover:bg-[#F4F2F8] whitespace-nowrap shrink-0 min-h-[44px]"
        >
          <Download className="h-4 w-4 text-[#5B21B6]" />
          Instalar no iPhone
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-[#1B1429]">
              <div className="flex items-start justify-between gap-4">
                <h3 className="text-lg font-bold">Instalar Avatix Post no iOS</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Fechar"
                  className="rounded-lg p-1.5 text-[#584E6E] hover:bg-[#F4F2F8]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <ol className="mt-4 space-y-2 text-sm leading-relaxed text-[#584E6E]">
                <li>1. Toque no ícone de <strong>Compartilhar</strong> na barra do Safari.</li>
                <li>2. Role para baixo e toque em <strong>Adicionar à Tela de Início</strong>.</li>
                <li>3. Confirme em <strong>Adicionar</strong> para abrir como aplicativo.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full rounded-xl bg-[#5B21B6] py-3 text-sm font-semibold text-white hover:bg-[#4C1D95]"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineBanner: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div
      role="status"
      className="fixed bottom-20 left-4 right-4 z-50 mx-auto flex max-w-md items-center justify-center gap-2 rounded-xl bg-[#140B24] px-4 py-3 text-sm font-medium text-[#A3E635] lg:bottom-6"
    >
      <WifiOff className="h-4 w-4 shrink-0" />
      Sem conexão — exibindo dados em cache local.
    </div>
  );
};
