import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Calendar as CalendarIcon, ChevronLeft, ChevronRight, Hash, Sparkles } from 'lucide-react';
import { type DashboardSnapshot, type PublicLinkedAccount } from '../../types';
import { apiRequest, toSaoPauloDateKey } from '../../lib/api';
import { AccountBadge } from '../AccountBadge';

interface CalendarTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onGoToQueue: () => void;
  onGoToAccounts: () => void;
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export const CalendarTab: React.FC<CalendarTabProps> = ({
  dashboard,
  onUpdate,
  onGoToQueue,
  onGoToAccounts,
}) => {
  const today = new Date();
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [selectedDateStr, setSelectedDateStr] = useState(() => toSaoPauloDateKey(today));
  const [timeStr, setTimeStr] = useState('08:00');
  const [baseCaption, setBaseCaption] = useState('');
  const [aiGenerated, setAiGenerated] = useState(false);
  const socialAccounts = useMemo(
    () => dashboard.accounts.filter((a) => a.provider !== 'google_drive'),
    [dashboard.accounts],
  );
  const initializedAccountsRef = useRef(socialAccounts.length > 0);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(() =>
    socialAccounts.map((a) => a.id),
  );
  const [newHashtagName, setNewHashtagName] = useState('');
  const [newHashtagTags, setNewHashtagTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const validIds = new Set(socialAccounts.map((a) => a.id));
    if (!initializedAccountsRef.current && socialAccounts.length > 0) {
      initializedAccountsRef.current = true;
      setSelectedAccountIds(socialAccounts.map((a) => a.id));
      return;
    }
    setSelectedAccountIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [socialAccounts]);

  const accountGroups = useMemo(() => {
    const groupsMap = new Map<
      string,
      { key: string; title: string; subtitle: string; accounts: PublicLinkedAccount[] }
    >();
    const otherAccounts: PublicLinkedAccount[] = [];

    for (const acc of socialAccounts) {
      if (acc.provider === 'facebook' || acc.provider === 'instagram') {
        const pageTitle =
          acc.linkedPageName ||
          (acc.provider === 'facebook' && acc.pageId ? acc.displayName : undefined);
        const key = acc.pageId
          ? `meta_page:${acc.pageId}`
          : pageTitle
            ? `meta_name:${pageTitle.toLowerCase().trim()}`
            : `meta_single:${acc.id}`;
        const existing = groupsMap.get(key);
        if (existing) {
          existing.accounts.push(acc);
          if (acc.linkedPageName && existing.title.startsWith('Instagram')) {
            existing.title = acc.linkedPageName;
          }
        } else {
          groupsMap.set(key, {
            key,
            title: pageTitle || `${acc.displayName} (sem Página vinculada)`,
            subtitle: pageTitle ? 'Cliente / Página Meta' : 'Conta Meta sem Página',
            accounts: [acc],
          });
        }
      } else {
        otherAccounts.push(acc);
      }
    }

    const result = Array.from(groupsMap.values());
    if (otherAccounts.length > 0) {
      result.push({
        key: 'other_networks',
        title: 'Outras redes sociais',
        subtitle: 'Threads · YouTube · LinkedIn · TikTok',
        accounts: otherAccounts,
      });
    }
    return result;
  }, [socialAccounts]);

  const pendingMedia = dashboard.media.filter((m) => m.hasOriginalFile);
  const scheduledMediaIds = new Set(
    dashboard.posts.filter((p) => p.status !== 'published').map((p) => p.mediaId),
  );
  const unscheduledMedia = pendingMedia.filter((m) => !scheduledMediaIds.has(m.id));
  const mediaToUse = unscheduledMedia.length > 0 ? unscheduledMedia : pendingMedia;

  const selectedAccounts = socialAccounts.filter((a) => selectedAccountIds.includes(a.id));
  const hasImageSelected = mediaToUse[0]?.mediaType === 'image';
  const hasYouTubeSelected = selectedAccounts.some((a) => a.provider === 'youtube');
  const hasLinkedInPageSelected = selectedAccounts.some(
    (a) => a.provider === 'linkedin' && a.accountType === 'page',
  );

  const daysInMonth = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const startPad = firstDay.getDay();
    const cells: Array<{ dateStr: string; day: number } | null> = [];
    for (let i = 0; i < startPad; i += 1) cells.push(null);
    for (let d = 1; d <= totalDays; d += 1) {
      const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ dateStr, day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const postsByDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const post of dashboard.posts) {
      const key = toSaoPauloDateKey(post.scheduledAt);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [dashboard.posts]);

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleScheduleSingleDay = async () => {
    setError('');
    setFeedback('');
    if (mediaToUse.length === 0) {
      setError('Suba ao menos uma foto ou vídeo na aba Upload primeiro.');
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('Vincule e selecione pelo menos uma conta de rede social.');
      return;
    }
    setBusy(true);
    try {
      const dt = new Date(`${selectedDateStr}T${timeStr}:00-03:00`);
      const targetMedia = mediaToUse[0];
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [
              {
                mediaId: targetMedia.id,
                scheduledAt: dt.toISOString(),
                baseCaption,
                accountIds: selectedAccountIds,
                aiGenerated,
              },
            ],
          }),
        },
      );
      onUpdate(res.dashboard);
      setFeedback(`1 post agendado para ${selectedDateStr} às ${timeStr}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao agendar.');
    } finally {
      setBusy(false);
    }
  };

  const handleAutoFill30Days = async () => {
    setError('');
    setFeedback('');
    if (mediaToUse.length === 0) {
      setError('Envie fotos ou vídeos na aba Upload antes de preencher o calendário.');
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('Vincule e selecione ao menos uma conta de rede social.');
      return;
    }
    setBusy(true);
    try {
      const start = new Date(`${selectedDateStr}T${timeStr}:00-03:00`);
      const slice = mediaToUse.slice(0, 30);
      const items = slice.map((media, idx) => {
        const dt = new Date(start.getTime() + idx * 24 * 60 * 60 * 1000);
        return {
          mediaId: media.id,
          scheduledAt: dt.toISOString(),
          baseCaption,
          accountIds: selectedAccountIds,
          aiGenerated,
        };
      });
      const res = await apiRequest<{ count: number; dashboard: DashboardSnapshot }>(
        '/api/posts/batch',
        {
          method: 'POST',
          body: JSON.stringify({ items }),
        },
      );
      onUpdate(res.dashboard);
      setFeedback(
        `${res.count} post(s) agendado(s) automaticamente — 1 por dia às ${timeStr} a partir de ${selectedDateStr}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao preencher automaticamente.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveHashtag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHashtagName.trim() || !newHashtagTags.trim()) return;
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/hashtags', {
        method: 'POST',
        body: JSON.stringify({ name: newHashtagName.trim(), tags: newHashtagTags.trim() }),
      });
      onUpdate(res.dashboard);
      setNewHashtagName('');
      setNewHashtagTags('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar hashtags.');
    }
  };

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
  });

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Monthly Calendar */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6 lg:col-span-7">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-xl font-bold capitalize text-[#140B24]">{monthLabel}</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              aria-label="Mês anterior"
              className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center border border-[#E4DFEE] text-[#140B24] hover:bg-[#F4F2F8]"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              aria-label="Próximo mês"
              className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center border border-[#E4DFEE] text-[#140B24] hover:bg-[#F4F2F8]"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-7 gap-1.5 text-center text-xs font-semibold text-[#584E6E]">
          {WEEKDAYS.map((wd) => (
            <div key={wd} className="py-1">
              {wd}
            </div>
          ))}
        </div>

        <div className="mt-1 grid grid-cols-7 gap-1.5">
          {daysInMonth.map((cell, idx) => {
            if (!cell) return <div key={`empty-${idx}`} />;
            const isSelected = cell.dateStr === selectedDateStr;
            const count = postsByDay.get(cell.dateStr) ?? 0;
            return (
              <button
                key={cell.dateStr}
                type="button"
                onClick={() => setSelectedDateStr(cell.dateStr)}
                className={`flex min-h-[54px] flex-col items-center justify-center rounded-xl border text-sm font-semibold tabular-nums transition-colors ${
                  isSelected
                    ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                    : count > 0
                      ? 'border-[#D8CEF0] bg-[#F4F2F8] text-[#140B24] hover:border-[#5B21B6]'
                      : 'border-[#E4DFEE] bg-white text-[#140B24] hover:bg-[#F4F2F8]'
                }`}
              >
                <span>{cell.day}</span>
                {count > 0 && (
                  <span
                    className={`mt-0.5 text-[11px] font-bold ${
                      isSelected ? 'text-[#A3E635]' : 'text-[#5B21B6]'
                    }`}
                  >
                    {count} post{count > 1 ? 's' : ''}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E4DFEE] pt-4 text-sm text-[#584E6E]">
          <span>
            Dia escolhido: <strong className="font-mono text-[#140B24]">{selectedDateStr}</strong>
          </span>
          <span>
            Mídias prontas: <strong className="font-mono text-[#5B21B6]">{mediaToUse.length}</strong>
          </span>
        </div>
      </section>

      {/* Right: Quick Scheduler + Caption & Hashtags */}
      <section className="space-y-5 lg:col-span-5">
        <div className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
          <h3 className="text-lg font-bold text-[#140B24]">Agendar lote ou dia único</h3>
          <div className="mt-2 rounded-xl bg-[#F4F2F8] p-3 text-xs leading-relaxed text-[#584E6E]">
            <p className="font-mono font-semibold text-[#140B24] tabular-nums">
              Mês atual ({dashboard.usage.currentMonthLabel}): {dashboard.usage.currentMonthCount} /{' '}
              {dashboard.plan.maxPostsPerMonth} posts
            </p>
            <p className="mt-0.5 font-mono tabular-nums">
              Próximo(s) mês(es): {dashboard.usage.nextMonthsCount} · Total na fila:{' '}
              {dashboard.usage.totalScheduledCount}
            </p>
            <p className="mt-1">{dashboard.usage.ruleText}</p>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="sched-date" className="block text-xs font-semibold text-[#584E6E]">
                Data inicial
              </label>
              <input
                id="sched-date"
                type="date"
                value={selectedDateStr}
                onChange={(e) => setSelectedDateStr(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2.5 text-sm font-medium text-[#140B24]"
              />
            </div>
            <div>
              <label htmlFor="sched-time" className="block text-xs font-semibold text-[#584E6E]">
                Horário
              </label>
              <input
                id="sched-time"
                type="time"
                value={timeStr}
                onChange={(e) => setTimeStr(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2.5 text-sm font-medium text-[#140B24]"
              />
            </div>
          </div>

          <div className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#584E6E]">
                Contas de destino ({selectedAccountIds.length}/{socialAccounts.length})
              </span>
              {socialAccounts.length > 1 && (
                <div className="flex items-center gap-2 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setSelectedAccountIds(socialAccounts.map((a) => a.id))}
                    className="text-[#5B21B6] hover:underline"
                  >
                    Marcar todas
                  </button>
                  <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setSelectedAccountIds([])}
                    className="text-[#584E6E] hover:text-[#140B24] hover:underline"
                  >
                    Limpar
                  </button>
                </div>
              )}
            </div>
            {socialAccounts.length === 0 ? (
              <div className="mt-2 rounded-xl bg-[#F4F2F8] p-3 text-sm text-[#584E6E]">
                Nenhuma rede vinculada ainda.{' '}
                <button
                  type="button"
                  onClick={onGoToAccounts}
                  className="font-bold text-[#5B21B6] underline"
                >
                  Vincular conta de teste
                </button>
              </div>
            ) : (
              <div className="mt-2 space-y-3">
                {accountGroups.map((group) => {
                  const groupIds = group.accounts.map((a) => a.id);
                  const allGroupSelected = groupIds.every((id) => selectedAccountIds.includes(id));
                  return (
                    <div
                      key={group.key}
                      className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-2.5"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-0.5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-[#140B24]">{group.title}</p>
                          <p className="text-[10px] font-medium text-[#584E6E]">{group.subtitle}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => setSelectedAccountIds(groupIds)}
                            className="text-[#5B21B6] hover:underline"
                          >
                            Só este grupo
                          </button>
                          <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedAccountIds((prev) =>
                                allGroupSelected
                                  ? prev.filter((id) => !groupIds.includes(id))
                                  : Array.from(new Set([...prev, ...groupIds])),
                              )
                            }
                            className="text-[#584E6E] hover:text-[#140B24] hover:underline"
                          >
                            {allGroupSelected ? 'Desmarcar' : 'Marcar'}
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-1.5">
                        {group.accounts.map((acc) => {
                          const active = selectedAccountIds.includes(acc.id);
                          return (
                            <button
                              key={acc.id}
                              type="button"
                              onClick={() => toggleAccount(acc.id)}
                              className={`w-full rounded-xl border px-3 py-2 text-left transition-colors ${
                                active
                                  ? 'border-[#5B21B6] bg-[#5B21B6] text-white'
                                  : 'border-[#E4DFEE] bg-white text-[#140B24] hover:bg-[#F4F2F8]'
                              }`}
                            >
                              <AccountBadge
                                provider={acc.provider}
                                displayName={acc.displayName}
                                handle={acc.handle}
                                avatarUrl={acc.avatarUrl}
                                accountType={acc.accountType}
                                mode={acc.mode}
                                size="sm"
                                inverted={active}
                              />
                              {(acc.provider === 'facebook' || acc.provider === 'instagram') &&
                                acc.linkedPageName && (
                                  <p
                                    className={`mt-1 truncate pl-9 font-mono text-[10px] ${
                                      active ? 'text-white/80' : 'text-[#5B21B6]'
                                    }`}
                                  >
                                    Página vinculada: {acc.linkedPageName}
                                  </p>
                                )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {hasImageSelected && hasYouTubeSelected && (
              <div className="mt-2.5 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div className="space-y-1.5">
                  <p>
                    A mídia atual é uma <strong>imagem</strong>: a API do YouTube aceita apenas vídeos
                    (MP4/MOV/WEBM). Se mantiver o YouTube, ele falhará isoladamente sem afetar as
                    demais redes, ou envie um vídeo na aba Upload.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedAccountIds((prev) =>
                        prev.filter(
                          (id) => socialAccounts.find((a) => a.id === id)?.provider !== 'youtube',
                        ),
                      )
                    }
                    className="inline-flex min-h-[30px] items-center rounded-lg border border-amber-300 bg-white px-2.5 font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Remover YouTube deste post
                  </button>
                </div>
              </div>
            )}

            {hasLinkedInPageSelected && (
              <div className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Página/empresa do LinkedIn exige aprovação de{' '}
                  <code>w_organization_social</code>. Se preferir, use seu{' '}
                  <strong>Perfil pessoal do LinkedIn</strong>; as demais redes continuam normais.
                </span>
              </div>
            )}
          </div>

          <div className="mt-4">
            <label htmlFor="base-caption" className="block text-xs font-semibold text-[#584E6E]">
              Legenda padrão (aplica em todos; você pode editar por rede na Fila)
            </label>
            <textarea
              id="base-caption"
              rows={3}
              value={baseCaption}
              onChange={(e) => setBaseCaption(e.target.value)}
              placeholder="Ex.: Novidade disponível hoje! Confira os detalhes no link da bio."
              className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] p-3 text-sm text-[#140B24] focus:border-[#5B21B6] focus:bg-white focus:outline-none"
            />
            {dashboard.hashtags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {dashboard.hashtags.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() =>
                      setBaseCaption((prev) => (prev ? `${prev}\n\n${group.tags}` : group.tags))
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-[#F4F2F8] px-2.5 py-1 text-xs font-semibold text-[#5B21B6] hover:bg-[#E4DFEE]"
                  >
                    <Hash className="h-3 w-3" />
                    {group.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-sm text-[#1B1429]">
            <input
              type="checkbox"
              checked={aiGenerated}
              onChange={(e) => setAiGenerated(e.target.checked)}
              className="h-4 w-4 accent-[#5B21B6]"
            />
            <span>Declarar que contém mídia gerada por IA</span>
          </label>

          {feedback && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F0FDF4] px-3 py-2.5 text-sm font-medium text-[#15803D]">
              <span>{feedback}</span>
              <button
                type="button"
                onClick={onGoToQueue}
                className="font-bold text-[#5B21B6] underline"
              >
                Revisar fila
              </button>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700">
              {error}
            </p>
          )}

          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAutoFill30Days()}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#A3E635] px-4 py-3 text-sm font-bold text-[#140B24] hover:bg-[#84CC16] disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" />
              Preencher automático (1/dia às {timeStr})
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleScheduleSingleDay()}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#E4DFEE] bg-[#F4F2F8] px-4 py-2.5 text-sm font-bold text-[#140B24] hover:bg-[#E4DFEE] disabled:opacity-60"
            >
              <CalendarIcon className="h-4 w-4 text-[#5B21B6]" />
              Agendar só neste dia ({selectedDateStr})
            </button>
          </div>
        </div>

        {/* Save Hashtag Group */}
        <form
          onSubmit={(e) => void handleSaveHashtag(e)}
          className="rounded-2xl border border-[#E4DFEE] bg-white p-5"
        >
          <h4 className="text-sm font-bold text-[#140B24]">Salvar grupo de hashtags</h4>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              placeholder="Nome (ex.: Promoções)"
              value={newHashtagName}
              onChange={(e) => setNewHashtagName(e.target.value)}
              className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="#promocao #oferta"
              value={newHashtagTags}
              onChange={(e) => setNewHashtagTags(e.target.value)}
              className="rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            className="mt-3 min-h-[40px] rounded-lg bg-[#5B21B6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4C1D95]"
          >
            Salvar grupo
          </button>
        </form>
      </section>
    </div>
  );
};
