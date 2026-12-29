import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import { PROVIDER_META, type DashboardSnapshot, type PublicMediaItem } from '../../types';
import { apiRequest, formatBytes, inspectAndThumbnailFile } from '../../lib/api';

interface UploadTabProps {
  dashboard: DashboardSnapshot;
  onUpdate: (snap: DashboardSnapshot) => void;
  onGoToCalendar: () => void;
}

export const UploadTab: React.FC<UploadTabProps> = ({
  dashboard,
  onUpdate,
  onGoToCalendar,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [driveFolder, setDriveFolder] = useState('Posts do Mês');
  const [deleteFromDrive, setDeleteFromDrive] = useState(false);
  const [importingDrive, setImportingDrive] = useState(false);

  const storagePct = Math.min(
    100,
    dashboard.storage.limitBytes > 0
      ? Math.round((dashboard.storage.usedBytes / dashboard.storage.limitBytes) * 100)
      : 0,
  );

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 100);
    if (files.length === 0) return;
    setError('');
    setMessage('');
    setUploading(true);
    try {
      const inspected = await Promise.all(files.map((f) => inspectAndThumbnailFile(f)));
      const warnings = inspected
        .map((r, i) => (r.error ? `${files[i].name}: ${r.error}` : null))
        .filter((x): x is string => Boolean(x));

      const validIndices = inspected
        .map((r, i) => (!r.error ? i : -1))
        .filter((i) => i >= 0);

      if (validIndices.length === 0) {
        setError(`Nenhum arquivo pôde ser enviado. ${warnings.join(' · ')}`);
        return;
      }

      const validFiles = validIndices.map((i) => files[i]);
      const thumbs = validIndices.map((i) => inspected[i].thumb);
      const metas = validIndices.map((i) => ({
        width: inspected[i].width,
        height: inspected[i].height,
        durationSec: inspected[i].durationSec,
        aspectRatioLabel: inspected[i].aspectRatioLabel,
        isVertical916: inspected[i].isVertical916,
      }));

      const formData = new FormData();
      validFiles.forEach((f) => formData.append('files', f));
      formData.append('thumbnails', JSON.stringify(thumbs));
      formData.append('metas', JSON.stringify(metas));

      const res = await apiRequest<{ uploaded: PublicMediaItem[]; dashboard: DashboardSnapshot }>(
        '/api/media/upload',
        { method: 'POST', body: formData },
      );
      onUpdate(res.dashboard);
      setMessage(
        `${res.uploaded.length} arquivo(s) enviado(s) com criptografia. Pronto para agendar no calendário!`,
      );
      if (warnings.length > 0) {
        setError(`Alguns arquivos foram ignorados: ${warnings.join(' · ')}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar arquivos.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleImportDrive = async () => {
    setError('');
    setMessage('');
    setImportingDrive(true);
    try {
      const res = await apiRequest<{ imported: PublicMediaItem[]; dashboard: DashboardSnapshot }>(
        '/api/media/import-drive',
        {
          method: 'POST',
          body: JSON.stringify({
            folderName: driveFolder || 'Posts do Mês',
            deleteFromDriveOnPublish: deleteFromDrive,
          }),
        },
      );
      onUpdate(res.dashboard);
      setMessage(
        `${res.imported.length} mídia(s) importada(s) do Google Drive (modo demonstração). ${
          deleteFromDrive
            ? 'Exclusão no Drive marcada por você.'
            : 'Arquivos originais no Drive permanecerão intactos.'
        }`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao importar do Google Drive.');
    } finally {
      setImportingDrive(false);
    }
  };

  const persistOrder = async (items: PublicMediaItem[]) => {
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>('/api/media/reorder', {
        method: 'POST',
        body: JSON.stringify({ orderedIds: items.map((i) => i.id) }),
      });
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar ordem.');
    }
  };

  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= dashboard.media.length || from === to) return;
    const list = [...dashboard.media];
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    void persistOrder(list);
  };

  const handleDelete = async (id: string) => {
    setError('');
    try {
      const res = await apiRequest<{ dashboard: DashboardSnapshot }>(`/api/media/${id}`, {
        method: 'DELETE',
      });
      onUpdate(res.dashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir mídia.');
    }
  };

  const pendingMedia = dashboard.media.filter((m) => m.hasOriginalFile);
  const cleanedMedia = dashboard.media.filter((m) => !m.hasOriginalFile && m.originalDeletedAt);

  return (
    <div className="space-y-6">
      {/* Storage Quota Bar */}
      <section className="rounded-2xl border border-[#E4DFEE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold text-[#140B24]">Armazenamento temporário criptografado</h2>
            <p className="mt-1 text-sm text-[#584E6E]">
              Os arquivos originais aguardam aqui até a publicação e são excluídos automaticamente depois.
            </p>
          </div>
          <p className="font-mono text-sm font-semibold text-[#140B24] tabular-nums">
            {formatBytes(dashboard.storage.usedBytes)} / {formatBytes(dashboard.storage.limitBytes)}
          </p>
        </div>

        <div className="mt-4 h-3 w-full overflow-hidden rounded-full bg-[#F4F2F8]">
          <div
            className="h-full rounded-full bg-[#5B21B6] transition-all"
            style={{ width: `${Math.max(storagePct, dashboard.storage.usedBytes > 0 ? 3 : 0)}%` }}
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-[#584E6E]">
          <span>
            Originais aguardando:{' '}
            <strong className="font-mono text-[#140B24] tabular-nums">
              {dashboard.storage.pendingFilesCount} ({formatBytes(dashboard.storage.pendingOriginalsBytes)})
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Excluídos pós-post:{' '}
            <strong className="font-mono text-[#5B21B6] tabular-nums">
              {dashboard.storage.cleanedFilesCount}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Espaço liberado:{' '}
            <strong className="font-mono text-[#15803D] tabular-nums">
              {formatBytes(dashboard.storage.savedBytesByCleanup)}
            </strong>
          </span>
        </div>
      </section>

      {/* Drag and Drop Upload Zone */}
      <section className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingFiles(true);
            }}
            onDragLeave={() => setDraggingFiles(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDraggingFiles(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors sm:p-10 ${
              draggingFiles
                ? 'border-[#5B21B6] bg-[#F4F2F8]'
                : 'border-[#C9BEE0] bg-white hover:border-[#5B21B6]'
            }`}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#140B24] text-[#A3E635]">
              <Upload className="h-7 w-7" />
            </div>
            <h3 className="mt-4 text-xl font-bold text-[#140B24]">
              Arraste até 100 fotos ou vídeos aqui
            </h3>
            <p className="mt-1.5 max-w-md text-sm text-[#584E6E]">
              JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM. Cada arquivo fica isolado e criptografado na sua conta.
              Para Reels, TikTok e Shorts, prefira <strong>vertical 9:16</strong>.
            </p>
            <p className="mt-2 max-w-xl font-mono text-[11px] text-[#584E6E]">
              Limites por rede: Instagram/Threads {PROVIDER_META.instagram.maxImageMb} MB foto ·{' '}
              {PROVIDER_META.instagram.maxVideoMb} MB vídeo · TikTok {PROVIDER_META.tiktok.maxVideoMb} MB ·
              YouTube {PROVIDER_META.youtube.maxVideoMb} MB · LinkedIn {PROVIDER_META.linkedin.maxVideoMb} MB (teto atual servidor: 80 MB/arquivo).
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleUploadFiles(e.target.files);
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="mt-5 min-h-[48px] rounded-xl bg-[#A3E635] px-6 py-3 text-base font-bold text-[#140B24] transition-colors hover:bg-[#84CC16] disabled:opacity-60"
            >
              {uploading ? 'Criptografando e enviando...' : 'Escolher fotos e vídeos'}
            </button>
          </div>
        </div>

        {/* Google Drive Origin Card */}
        <div className="rounded-2xl border border-[#E4DFEE] bg-white p-5 lg:col-span-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F0FDF4] text-[#15803D]">
              <FolderOpen className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#140B24]">Google Drive (origem)</h3>
              <p className="text-xs text-[#584E6E]">
                {dashboard.oauthStatus.google_drive.configured
                  ? 'OAuth Google configurado'
                  : 'Modo demonstração (aguarda OAuth Google)'}
              </p>
            </div>
          </div>

          <div className="mt-4">
            <label htmlFor="drive-folder" className="block text-sm font-semibold text-[#1B1429]">
              Nome da pasta
            </label>
            <input
              id="drive-folder"
              type="text"
              value={driveFolder}
              onChange={(e) => setDriveFolder(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[#E4DFEE] bg-[#FAFAFA] px-3 py-2.5 text-sm text-[#1B1429] focus:border-[#5B21B6] focus:outline-none"
            />
          </div>

          <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-[#584E6E]">
            <input
              type="checkbox"
              checked={deleteFromDrive}
              onChange={(e) => setDeleteFromDrive(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#5B21B6]"
            />
            <span>
              Apagar arquivo também do meu Google Drive após publicar (desmarcado por padrão — só a
              cópia do Avatix Post é removida).
            </span>
          </label>

          <button
            type="button"
            disabled={importingDrive}
            onClick={() => void handleImportDrive()}
            className="mt-5 min-h-[44px] w-full rounded-xl border border-[#E4DFEE] bg-[#F4F2F8] px-4 py-2.5 text-sm font-bold text-[#140B24] transition-colors hover:bg-[#E4DFEE] disabled:opacity-60"
          >
            {importingDrive ? 'Importando...' : 'Importar 3 mídias de exemplo'}
          </button>
        </div>
      </section>

      {message && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#F0FDF4] px-4 py-3 text-sm font-medium text-[#15803D]">
          <span>{message}</span>
          <button
            type="button"
            onClick={onGoToCalendar}
            className="font-bold text-[#5B21B6] underline whitespace-nowrap"
          >
            Agendar no calendário
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Large Reorderable Media Grid */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xl font-bold text-[#140B24]">
              Mídias aguardando agendamento ({pendingMedia.length})
            </h3>
            <p className="text-sm text-[#584E6E]">
              Arraste os cartões ou use as setas para definir a ordem da sua fila mensal.
            </p>
          </div>
          {pendingMedia.length > 0 && (
            <button
              type="button"
              onClick={onGoToCalendar}
              className="min-h-[44px] rounded-xl bg-[#5B21B6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4C1D95]"
            >
              Ir para o calendário
            </button>
          )}
        </div>

        {pendingMedia.length === 0 ? (
          <div className="rounded-2xl border border-[#E4DFEE] bg-white p-10 text-center">
            <p className="text-base font-semibold text-[#140B24]">
              Nenhuma mídia aguardando postagem no momento.
            </p>
            <p className="mt-1 text-sm text-[#584E6E]">
              Envie fotos ou vídeos acima — ou importe uma pasta de exemplo do Google Drive — para montar sua fila.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {pendingMedia.map((item) => {
              const globalIndex = dashboard.media.findIndex((m) => m.id === item.id);
              return (
                <article
                  key={item.id}
                  draggable
                  onDragStart={() => setDragIndex(globalIndex)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIndex !== null && dragIndex !== globalIndex) {
                      moveItem(dragIndex, globalIndex);
                    }
                    setDragIndex(null);
                  }}
                  className="group overflow-hidden rounded-2xl border border-[#E4DFEE] bg-white transition-transform hover:border-[#5B21B6]"
                >
                  <div className="relative aspect-[4/3] bg-[#140B24]">
                    <img
                      src={item.thumbUrl}
                      alt={item.filename}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                    <span className="absolute left-2 top-2 rounded-md bg-[#140B24]/80 px-2 py-1 font-mono text-xs font-bold text-[#A3E635] tabular-nums">
                      #{globalIndex + 1}
                    </span>
                    <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-[#140B24]/80 px-2 py-1 text-xs font-medium text-white">
                      {item.mediaType === 'video' ? (
                        <Video className="h-3.5 w-3.5" />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5" />
                      )}
                      {item.mediaType === 'video' ? 'Vídeo' : 'Foto'}
                    </span>
                  </div>

                  <div className="p-3">
                    <p className="truncate text-sm font-semibold text-[#140B24]" title={item.filename}>
                      {item.filename}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-[#584E6E] tabular-nums">
                      {formatBytes(item.originalSizeBytes)} ·{' '}
                      {item.source === 'google_drive' ? 'Drive' : 'Upload'}
                      {item.durationSec ? ` · ${item.durationSec}s` : ''}
                    </p>
                    {(item.aspectRatioLabel || item.width) && (
                      <p
                        className={`mt-0.5 text-[11px] font-semibold ${
                          item.isVertical916 ? 'text-[#15803D]' : 'text-[#584E6E]'
                        }`}
                      >
                        {item.aspectRatioLabel || `${item.width}×${item.height}`}
                        {!item.isVertical916 && item.mediaType === 'video' ? ' (não é 9:16)' : ''}
                      </p>
                    )}

                    <div className="mt-3 flex items-center justify-between gap-1 border-t border-[#E4DFEE] pt-2">
                      <div className="flex items-center gap-1">
                        <span className="hidden cursor-grab text-[#584E6E] sm:inline-flex" title="Arrastar">
                          <GripVertical className="h-4 w-4" />
                        </span>
                        <button
                          type="button"
                          onClick={() => moveItem(globalIndex, globalIndex - 1)}
                          aria-label="Mover para antes"
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#584E6E] hover:bg-[#F4F2F8]"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveItem(globalIndex, globalIndex + 1)}
                          aria-label="Mover para depois"
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#584E6E] hover:bg-[#F4F2F8]"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        aria-label={`Excluir ${item.filename}`}
                        className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {cleanedMedia.length > 0 && (
        <section className="border-t border-[#E4DFEE] pt-6">
          <h3 className="text-base font-bold text-[#140B24]">
            Arquivos já publicados e excluídos do servidor ({cleanedMedia.length})
          </h3>
          <p className="mt-1 text-sm text-[#584E6E]">
            Apenas a miniatura leve permanece aqui para histórico e comprovação.
          </p>
          <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-6">
            {cleanedMedia.slice(0, 12).map((item) => (
              <div key={item.id} className="overflow-hidden rounded-xl border border-[#E4DFEE] bg-white">
                <img
                  src={item.thumbUrl}
                  alt={item.filename}
                  referrerPolicy="no-referrer"
                  className="aspect-square w-full object-cover"
                />
                <p className="truncate px-2 py-1 text-[11px] text-[#584E6E]">Original excluído</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
