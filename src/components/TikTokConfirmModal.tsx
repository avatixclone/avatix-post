import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { validateAndNormalizeHashtags } from '../lib/captionUtils';
import type {
  PublicLinkedAccount,
  TikTokConfig,
  TikTokCreatorInfo,
  TikTokDirectPostConfig,
  TikTokPublishMode,
} from '../types';

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Público (todos podem ver)',
  MUTUAL_FOLLOW_FRIENDS: 'Amigos mútuos',
  FOLLOWER_OF_CREATOR: 'Seguidores',
  SELF_ONLY: 'Somente eu (privado)',
};

export interface TikTokConfirmModalProps {
  open: boolean;
  account: PublicLinkedAccount;
  tiktokConfig?: TikTokConfig;
  initialCaption: string;
  initialAiGenerated: boolean;
  videoDurationSec?: number;
  existingConfig?: TikTokDirectPostConfig;
  confirmButtonLabel?: string;
  onCancel: () => void;
  onConfirm: (config: TikTokDirectPostConfig) => void;
}

interface CreatorInfoResponse {
  ok: boolean;
  mode?: 'demo' | 'oauth';
  tiktokConfig?: TikTokConfig;
  grantedScopes?: string[];
  directPostAvailable?: boolean;
  creatorInfo?: TikTokCreatorInfo;
  errorCode?: string;
  error?: string;
}

export const TikTokConfirmModal: React.FC<TikTokConfirmModalProps> = ({
  open,
  account,
  tiktokConfig,
  initialCaption,
  initialAiGenerated,
  videoDurationSec,
  existingConfig,
  confirmButtonLabel = 'Confirmar e continuar',
  onCancel,
  onConfirm,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [creatorInfo, setCreatorInfo] = useState<TikTokCreatorInfo | null>(null);
  const [effectiveConfig, setEffectiveConfig] = useState<TikTokConfig | undefined>(tiktokConfig);
  const [grantedScopes, setGrantedScopes] = useState<string[]>(account.metaPermissions || []);
  const [directPostAvailable, setDirectPostAvailable] = useState(true);

  const [mode, setMode] = useState<TikTokPublishMode>(
    existingConfig?.mode ||
      (tiktokConfig?.directPostEnabled ? tiktokConfig.defaultPublishMode : 'upload_draft'),
  );
  const [title, setTitle] = useState(existingConfig?.title || initialCaption || '');
  // Per TikTok Direct Post guidelines: privacy MUST start empty (NO pre-selected default!)
  const [privacyLevel, setPrivacyLevel] = useState(existingConfig?.privacyLevel || '');
  const [allowComment, setAllowComment] = useState(
    existingConfig ? !existingConfig.disableComment : false,
  );
  const [allowDuet, setAllowDuet] = useState(
    existingConfig ? !existingConfig.disableDuet : false,
  );
  const [allowStitch, setAllowStitch] = useState(
    existingConfig ? !existingConfig.disableStitch : false,
  );
  const [commercialDisclosure, setCommercialDisclosure] = useState(
    Boolean(existingConfig?.brandContentToggle || existingConfig?.brandOrganicToggle),
  );
  const [brandOrganic, setBrandOrganic] = useState(Boolean(existingConfig?.brandOrganicToggle));
  const [brandContent, setBrandContent] = useState(Boolean(existingConfig?.brandContentToggle));
  const [isAigc, setIsAigc] = useState(
    existingConfig ? Boolean(existingConfig.isAigc) : Boolean(initialAiGenerated),
  );
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setLoadError('');
    setOwnerConfirmed(false);
    setTitle(existingConfig?.title || initialCaption || '');
    setPrivacyLevel(existingConfig?.privacyLevel || '');
    setIsAigc(existingConfig ? Boolean(existingConfig.isAigc) : Boolean(initialAiGenerated));
    setCommercialDisclosure(
      Boolean(existingConfig?.brandContentToggle || existingConfig?.brandOrganicToggle),
    );
    setBrandOrganic(Boolean(existingConfig?.brandOrganicToggle));
    setBrandContent(Boolean(existingConfig?.brandContentToggle));

    void apiRequest<CreatorInfoResponse>(`/api/accounts/${account.id}/tiktok-creator-info`)
      .then((res) => {
        if (!active) return;
        if (res.tiktokConfig) setEffectiveConfig(res.tiktokConfig);
        if (Array.isArray(res.grantedScopes)) setGrantedScopes(res.grantedScopes);
        if (typeof res.directPostAvailable === 'boolean') {
          setDirectPostAvailable(res.directPostAvailable);
        }
        if (res.ok && res.creatorInfo) {
          setCreatorInfo(res.creatorInfo);
          if (res.creatorInfo.commentDisabled) setAllowComment(false);
          if (res.creatorInfo.duetDisabled) setAllowDuet(false);
          if (res.creatorInfo.stitchDisabled) setAllowStitch(false);
        } else {
          setLoadError(
            res.error || 'Não foi possível carregar as opções da conta no TikTok (creator_info).',
          );
          if (res.directPostAvailable === false) {
            setMode('upload_draft');
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Erro ao consultar opções da conta no TikTok.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, account.id, existingConfig, initialCaption, initialAiGenerated]);

  if (!open) return null;

  const isDirectPost = mode === 'direct_post';
  const privacyOptions = creatorInfo?.privacyLevelOptions || [];
  const auditApproved = Boolean(effectiveConfig?.auditApproved);
  const maxDurationSec = creatorInfo?.maxVideoPostDurationSec || 600;
  const exceedsDuration =
    typeof videoDurationSec === 'number' && videoDurationSec > maxDurationSec;
  const brandedWithSelfOnly = isDirectPost && commercialDisclosure && brandContent && privacyLevel === 'SELF_ONLY';
  const missingCommercialChoice =
    isDirectPost && commercialDisclosure && !brandOrganic && !brandContent;

  const rawHashtagsInTitle = (title.match(/(?:^|\s)(#[\p{L}\p{N}_]+)/gu) || []).map((h) => h.trim());
  const hashCheck = validateAndNormalizeHashtags(rawHashtagsInTitle);

  const canConfirm =
    ownerConfirmed &&
    !missingCommercialChoice &&
    !brandedWithSelfOnly &&
    (!isDirectPost ||
      (directPostAvailable &&
        !loading &&
        Boolean(privacyLevel.trim()) &&
        !exceedsDuration &&
        !loadError));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirm) return;
    onConfirm({
      mode,
      title: title.trim().slice(0, 2200),
      privacyLevel: isDirectPost ? privacyLevel : '',
      disableComment: isDirectPost ? (creatorInfo?.commentDisabled ? true : !allowComment) : true,
      disableDuet: isDirectPost ? (creatorInfo?.duetDisabled ? true : !allowDuet) : true,
      disableStitch: isDirectPost ? (creatorInfo?.stitchDisabled ? true : !allowStitch) : true,
      brandContentToggle: isDirectPost && commercialDisclosure ? brandContent : false,
      brandOrganicToggle: isDirectPost && commercialDisclosure ? brandOrganic : false,
      isAigc,
      confirmedByOwner: ownerConfirmed,
      confirmedAt: new Date().toISOString(),
      creatorUsername: creatorInfo?.creatorUsername || account.handle.replace(/^@/, ''),
      creatorMaxDurationSec: creatorInfo?.maxVideoPostDurationSec,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirmação TikTok Direct Post"
    >
      <form
        onSubmit={handleSubmit}
        className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E4DFEE] bg-white p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-[#140B24]">
              Confirmar envio para o TikTok
            </h3>
            <p className="mt-0.5 text-xs text-[#584E6E]">
              Obrigatório antes de publicar ou agendar via Content Posting API.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar"
            className="rounded-lg p-1.5 text-[#584E6E] hover:bg-[#F4F2F8]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Real Creator Info */}
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-3">
          {(creatorInfo?.creatorAvatarUrl || account.avatarUrl) ? (
            <img
              src={creatorInfo?.creatorAvatarUrl || account.avatarUrl}
              alt={creatorInfo?.creatorNickname || account.displayName}
              className="h-11 w-11 rounded-full object-cover"
            />
          ) : (
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#140B24] text-sm font-bold text-white">
              TT
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-[#140B24]">
              {creatorInfo?.creatorNickname || account.displayName}
            </p>
            <p className="truncate font-mono text-xs text-[#584E6E]">
              @{creatorInfo?.creatorUsername || account.handle.replace(/^@/, '')}
              {effectiveConfig ? ` · ${effectiveConfig.environment === 'production' ? 'Production' : 'Sandbox'}` : ''}
            </p>
            {grantedScopes.length > 0 && (
              <p className="mt-0.5 truncate font-mono text-[10px] text-[#5B21B6]">
                Escopos autorizados: {grantedScopes.join(', ')}
              </p>
            )}
          </div>
        </div>

        {/* Pre-audit warning */}
        {!auditApproved && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <strong>Aviso de pré-auditoria TikTok:</strong> enquanto o aplicativo aguarda
              aprovação da auditoria oficial, o TikTok pode restringir a visualização (por exemplo,
              manter o vídeo como privado / <code>SELF_ONLY</code>) e aplicar limites de envio.
            </p>
          </div>
        )}

        {/* Mode selection */}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={!directPostAvailable}
            onClick={() => setMode('direct_post')}
            className={`rounded-xl border p-3 text-left text-xs transition ${
              isDirectPost
                ? 'border-[#5B21B6] bg-[#F4F2F8] text-[#140B24]'
                : 'border-[#E4DFEE] bg-white text-[#584E6E] hover:bg-[#FAFAFA]'
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <p className="flex items-center gap-1.5 font-bold text-[#140B24]">
              <Send className="h-3.5 w-3.5 text-[#5B21B6]" />
              Publicar direto (Direct Post)
            </p>
            <p className="mt-1 text-[11px] text-[#584E6E]">
              Usa <code>video.publish</code> com opções reais da conta.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setMode('upload_draft')}
            className={`rounded-xl border p-3 text-left text-xs transition ${
              !isDirectPost
                ? 'border-[#5B21B6] bg-[#F4F2F8] text-[#140B24]'
                : 'border-[#E4DFEE] bg-white text-[#584E6E] hover:bg-[#FAFAFA]'
            }`}
          >
            <p className="flex items-center gap-1.5 font-bold text-[#140B24]">
              <Lock className="h-3.5 w-3.5 text-[#5B21B6]" />
              Enviar como rascunho
            </p>
            <p className="mt-1 text-[11px] text-[#584E6E]">
              Usa <code>video.upload</code> (caixa de entrada do app TikTok).
            </p>
          </button>
        </div>

        {loading && (
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#F4F2F8] p-3 text-xs text-[#5B21B6]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Consultando <code>creator_info</code> oficial da conta no TikTok...
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Não foi possível validar Direct Post</p>
              <p className="mt-0.5">{loadError}</p>
            </div>
          </div>
        )}

        {exceedsDuration && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Este vídeo tem {Math.round(videoDurationSec || 0)}s, acima do limite atual da conta
              TikTok ({maxDurationSec}s). Use um vídeo mais curto.
            </p>
          </div>
        )}

        {/* Caption / Title */}
        <div className="mt-4">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-[#140B24]" htmlFor="tiktok-caption">
              Legenda / título do vídeo
            </label>
            <span className="font-mono text-[11px] text-[#584E6E] tabular-nums">
              {title.length}/2200
            </span>
          </div>
          <textarea
            id="tiktok-caption"
            rows={3}
            maxLength={2200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Escreva a legenda e #hashtags para o TikTok..."
            className="mt-1.5 w-full rounded-xl border border-[#C9BEE0] px-3 py-2 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
          />
          {hashCheck.warnings.length > 0 && (
            <p className="mt-1 text-[11px] text-amber-800">{hashCheck.warnings[0]}</p>
          )}
        </div>

        {/* Direct Post specific controls */}
        {isDirectPost && (
          <div className="mt-4 space-y-4">
            {/* Privacy level — NO pre-selection! */}
            <div>
              <label className="text-xs font-bold text-[#140B24]" htmlFor="tiktok-privacy">
                Quem pode ver este vídeo? <span className="text-red-600">*</span>
              </label>
              <select
                id="tiktok-privacy"
                value={privacyLevel}
                onChange={(e) => setPrivacyLevel(e.target.value)}
                required
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#C9BEE0] bg-white px-3 text-sm text-[#140B24] focus:border-[#5B21B6] focus:outline-none"
              >
                <option value="">Selecione manualmente a privacidade...</option>
                {privacyOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {PRIVACY_LABELS[opt] || opt}
                  </option>
                ))}
              </select>
              {creatorInfo && (
                <p className="mt-1 font-mono text-[11px] text-[#584E6E]">
                  Duração máxima permitida na conta: {maxDurationSec}s
                </p>
              )}
            </div>

            {/* Interactions */}
            <div>
              <p className="text-xs font-bold text-[#140B24]">Permitir interações</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <label className="flex items-center gap-2 rounded-lg border border-[#E4DFEE] px-3 py-2 text-xs text-[#1B1429]">
                  <input
                    type="checkbox"
                    checked={allowComment}
                    disabled={Boolean(creatorInfo?.commentDisabled)}
                    onChange={(e) => setAllowComment(e.target.checked)}
                    className="h-4 w-4 accent-[#5B21B6]"
                  />
                  <span>Comentários</span>
                </label>
                <label className="flex items-center gap-2 rounded-lg border border-[#E4DFEE] px-3 py-2 text-xs text-[#1B1429]">
                  <input
                    type="checkbox"
                    checked={allowDuet}
                    disabled={Boolean(creatorInfo?.duetDisabled)}
                    onChange={(e) => setAllowDuet(e.target.checked)}
                    className="h-4 w-4 accent-[#5B21B6]"
                  />
                  <span>Dueto</span>
                </label>
                <label className="flex items-center gap-2 rounded-lg border border-[#E4DFEE] px-3 py-2 text-xs text-[#1B1429]">
                  <input
                    type="checkbox"
                    checked={allowStitch}
                    disabled={Boolean(creatorInfo?.stitchDisabled)}
                    onChange={(e) => setAllowStitch(e.target.checked)}
                    className="h-4 w-4 accent-[#5B21B6]"
                  />
                  <span>Costura (Stitch)</span>
                </label>
              </div>
              {(creatorInfo?.commentDisabled ||
                creatorInfo?.duetDisabled ||
                creatorInfo?.stitchDisabled) && (
                <p className="mt-1 text-[11px] text-[#584E6E]">
                  Opções desabilitadas estão bloqueadas nas configurações da própria conta TikTok.
                </p>
              )}
            </div>

            {/* Commercial content disclosure */}
            <div className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-3">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-bold text-[#140B24]">
                <span>Este vídeo promove uma marca, produto ou serviço?</span>
                <input
                  type="checkbox"
                  checked={commercialDisclosure}
                  onChange={(e) => {
                    setCommercialDisclosure(e.target.checked);
                    if (!e.target.checked) {
                      setBrandOrganic(false);
                      setBrandContent(false);
                    }
                  }}
                  className="h-4 w-4 accent-[#5B21B6]"
                />
              </label>

              {commercialDisclosure && (
                <div className="mt-2.5 space-y-2 border-t border-[#E4DFEE] pt-2.5 text-xs text-[#1B1429]">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      checked={brandOrganic}
                      onChange={(e) => setBrandOrganic(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
                    />
                    <span>
                      <strong>Sua marca</strong> — promove você ou o seu próprio negócio.
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      checked={brandContent}
                      onChange={(e) => setBrandContent(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
                    />
                    <span>
                      <strong>Conteúdo patrocinado (marca de terceiro)</strong> — parceria paga com
                      terceiros.
                    </span>
                  </label>
                  {missingCommercialChoice && (
                    <p className="text-[11px] font-semibold text-red-700">
                      Marque &ldquo;Sua marca&rdquo; e/ou &ldquo;Conteúdo patrocinado&rdquo;.
                    </p>
                  )}
                  {brandedWithSelfOnly && (
                    <p className="text-[11px] font-semibold text-red-700">
                      Conteúdo patrocinado de terceiros não pode ser publicado como &ldquo;Somente
                      eu&rdquo;.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* AI-generated content declaration */}
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#D8CEF0] bg-[#F4F2F8] p-3 text-xs text-[#140B24]">
          <input
            type="checkbox"
            checked={isAigc}
            onChange={(e) => setIsAigc(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
          />
          <span>
            <strong>Declaração de conteúdo gerado por IA (AIGC)</strong> — marca o vídeo como
            gerado ou editado significativamente por inteligência artificial.
          </span>
        </label>

        {/* Mandatory explicit owner confirmation */}
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#140B24] bg-white p-3 text-xs text-[#140B24]">
          <input
            type="checkbox"
            checked={ownerConfirmed}
            onChange={(e) => setOwnerConfirmed(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
          />
          <span>
            <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-[#5B21B6]" />
            Eu confirmo como dono da conta que revisei legenda, privacidade, interações,
            divulgação comercial e declaração de IA, e autorizo o envio{' '}
            <strong>{isDirectPost ? 'via Direct Post' : 'como rascunho'}</strong>.
          </span>
        </label>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] rounded-xl border border-[#D8CEF0] px-4 text-sm font-semibold text-[#140B24] hover:bg-[#F4F2F8]"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!canConfirm}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#5B21B6] px-5 text-sm font-bold text-white hover:bg-[#4C1D95] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4" />
            {confirmButtonLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
