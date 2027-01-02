import React, { useEffect, useState } from 'react';
import {
  Bot,
  Calendar,
  CreditCard,
  Link2,
  ListChecks,
  LogOut,
  Megaphone,
  Shield,
  Upload,
} from 'lucide-react';
import type { DashboardSnapshot } from '../types';
import { apiRequest } from '../lib/api';
import { BrandMark, PWAInstallButton } from './BrandMark';
import { AccountsTab } from './tabs/AccountsTab';
import { AdminTab } from './tabs/AdminTab';
import { AdsTab } from './tabs/AdsTab';
import { CalendarTab } from './tabs/CalendarTab';
import { McpTab } from './tabs/McpTab';
import { PlanTab } from './tabs/PlanTab';
import { QueueTab } from './tabs/QueueTab';
import { UploadTab } from './tabs/UploadTab';

export type WorkspaceTabId = 'upload' | 'calendar' | 'queue' | 'accounts' | 'ads' | 'plan' | 'mcp' | 'admin';

interface WorkspaceProps {
  dashboard: DashboardSnapshot;
  initialTab?: WorkspaceTabId;
  allowAdminAccess?: boolean;
  onUpdate: (snap: DashboardSnapshot) => void;
  onRefreshDashboard: () => Promise<void>;
  onLogout: () => Promise<void>;
  onNavigateLegal: (path: '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => void;
}

const CLIENT_NAV_ITEMS: Array<{
  id: WorkspaceTabId;
  label: string;
  mobileLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'upload', label: 'Novo lote', mobileLabel: 'Lote', icon: Upload },
  { id: 'calendar', label: 'Calendário', icon: Calendar },
  { id: 'queue', label: 'Fila', icon: ListChecks },
  { id: 'accounts', label: 'Contas', icon: Link2 },
  { id: 'ads', label: 'Anúncios', icon: Megaphone },
  { id: 'plan', label: 'Plano', icon: CreditCard },
  { id: 'mcp', label: 'Assistentes (MCP)', mobileLabel: 'MCP', icon: Bot },
];

export const Workspace: React.FC<WorkspaceProps> = ({
  dashboard,
  initialTab = 'upload',
  allowAdminAccess = false,
  onUpdate,
  onRefreshDashboard,
  onLogout,
  onNavigateLegal,
}) => {
  const isAdmin = dashboard.user.role === 'admin';
  const showAdminNav = isAdmin;
  const navItems = showAdminNav
    ? [...CLIENT_NAV_ITEMS, { id: 'admin' as WorkspaceTabId, label: 'Admin', icon: Shield }]
    : CLIENT_NAV_ITEMS;

  const [activeTab, setActiveTab] = useState<WorkspaceTabId>(
    initialTab === 'admin' && !allowAdminAccess ? 'upload' : initialTab,
  );
  const [dismissedQuotaMsg, setDismissedQuotaMsg] = useState<string | null>(null);

  const hasLiveQueueActivity = Boolean(
    (dashboard.scheduler?.pendingScheduledCount ?? 0) > 0 ||
      (dashboard.scheduler?.dueOverdueCount ?? 0) > 0 ||
      dashboard.posts.some((p) => p.status === 'publishing'),
  );

  useEffect(() => {
    if (!hasLiveQueueActivity) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void onRefreshDashboard();
    }, 18_000);
    return () => window.clearInterval(timer);
  }, [hasLiveQueueActivity, onRefreshDashboard]);

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#1B1429] lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[#E4DFEE] lg:bg-white">
        <div className="border-b border-[#E4DFEE] px-5 py-5">
          <BrandMark />
        </div>

        <nav aria-label="Menu do aplicativo" className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex min-h-[46px] w-full items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors ${
                  active
                    ? 'bg-[#5B21B6] text-white'
                    : 'text-[#584E6E] hover:bg-[#F4F2F8] hover:text-[#140B24]'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-3 border-t border-[#E4DFEE] p-4">
          <PWAInstallButton compact />
          <div className="text-xs text-[#584E6E]">
            <p className="truncate font-semibold text-[#140B24]">{dashboard.user.name}</p>
            <p className="truncate">{dashboard.user.email}</p>
            <p className="mt-0.5 font-mono text-[#5B21B6]">{dashboard.plan.name}</p>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => onNavigateLegal('/exclusao-de-dados')}
              className="text-xs font-medium text-[#584E6E] hover:text-[#5B21B6] hover:underline"
            >
              Exclusão / LGPD
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <LogOut className="h-4 w-4" />
              Sair
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact Mobile Top Header */}
        <header className="sticky top-0 z-30 flex h-[54px] items-center justify-between border-b border-[#E4DFEE] bg-white/95 px-4 backdrop-blur-md lg:h-16 lg:px-8">
          <div className="lg:hidden">
            <BrandMark />
          </div>
          <div className="hidden lg:block">
            <h1 className="text-lg font-bold text-[#140B24]">
              {activeTab === 'admin'
                ? 'Admin AVATIX'
                : activeTab === 'mcp'
                  ? 'Configurações · Assistentes de IA (MCP)'
                  : CLIENT_NAV_ITEMS.find((i) => i.id === activeTab)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {showAdminNav && (
              <button
                type="button"
                onClick={() => setActiveTab('admin')}
                className="min-h-[38px] rounded-lg px-2.5 text-xs font-semibold text-[#5B21B6] hover:bg-[#F4F2F8] lg:hidden"
              >
                Admin
              </button>
            )}
            <button
              type="button"
              onClick={() => void onLogout()}
              aria-label="Sair"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E4DFEE] px-2.5 text-xs font-semibold text-[#140B24] hover:bg-[#F4F2F8] lg:hidden"
            >
              <LogOut className="h-4 w-4" />
            </button>
            <div className="hidden items-center gap-3 text-sm text-[#584E6E] lg:flex">
              <span className="font-mono text-xs tabular-nums" title={dashboard.usage.ruleText}>
                {dashboard.usage.currentMonthCount}/
                {dashboard.plan.maxPostsPerMonth >= 99999 ? '∞' : dashboard.plan.maxPostsPerMonth} neste mês
                {dashboard.usage.nextMonthsCount > 0
                  ? ` · +${dashboard.usage.nextMonthsCount} próximo(s) mês(es)`
                  : ''}
              </span>
              <span className="text-[#C9BEE0]" aria-hidden="true">·</span>
              <span className="font-semibold text-[#140B24]">{dashboard.plan.name}</span>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 lg:px-8 lg:py-8">
          {dashboard.systemAlerts && dashboard.systemAlerts.length > 0 && (
            <div className="mb-4 space-y-2">
              {dashboard.systemAlerts.slice(0, 3).map((alert) => (
                <div
                  key={alert.id}
                  role="alert"
                  className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
                    alert.severity === 'critical'
                      ? 'border-red-200 bg-red-50 text-red-950'
                      : 'border-amber-200 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-bold">{alert.title}</p>
                    <p className="mt-0.5 leading-relaxed">{alert.message}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveTab('accounts')}
                      className="rounded-lg bg-[#5B21B6] px-2.5 py-1.5 font-bold text-white hover:bg-[#4C1D95]"
                    >
                      Revincular em Contas
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('queue')}
                      className="rounded-lg border border-current/25 bg-white/80 px-2.5 py-1.5 font-semibold"
                    >
                      Ver Fila
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void apiRequest<{ dashboard: DashboardSnapshot }>(`/api/alerts/${alert.id}/dismiss`, {
                          method: 'POST',
                        })
                          .then((res) => onUpdate(res.dashboard))
                          .catch(() => undefined);
                      }}
                      className="px-1 font-semibold underline"
                    >
                      Dispensar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {dashboard.quotaWarning && dismissedQuotaMsg !== dashboard.quotaWarning && (
            <div
              role="status"
              className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-950"
            >
              <span>{dashboard.quotaWarning}</span>
              <button
                type="button"
                onClick={() => setDismissedQuotaMsg(dashboard.quotaWarning || null)}
                className="shrink-0 font-bold underline"
              >
                Dispensar
              </button>
            </div>
          )}
          {activeTab === 'upload' && (
            <UploadTab
              dashboard={dashboard}
              onUpdate={onUpdate}
              onGoToCalendar={() => setActiveTab('calendar')}
              onGoToQueue={() => setActiveTab('queue')}
            />
          )}
          {activeTab === 'calendar' && (
            <CalendarTab
              dashboard={dashboard}
              onUpdate={onUpdate}
              onGoToQueue={() => setActiveTab('queue')}
              onGoToAccounts={() => setActiveTab('accounts')}
            />
          )}
          {activeTab === 'queue' && (
            <QueueTab
              dashboard={dashboard}
              onUpdate={onUpdate}
              onGoToAccounts={() => setActiveTab('accounts')}
            />
          )}
          {activeTab === 'accounts' && (
            <AccountsTab dashboard={dashboard} onUpdate={onUpdate} />
          )}
          {activeTab === 'ads' && (
            <AdsTab
              dashboard={dashboard}
              onGoToPlan={() => setActiveTab('plan')}
            />
          )}
          {activeTab === 'plan' && (
            <PlanTab
              dashboard={dashboard}
              onUpdate={onUpdate}
              onAccountDeleted={() => {
                void onLogout();
              }}
              onNavigateLegal={onNavigateLegal}
              onOpenMcp={() => setActiveTab('mcp')}
            />
          )}
          {activeTab === 'mcp' && (
            <McpTab
              dashboard={dashboard}
              onUpdate={onUpdate}
              onRefreshDashboard={onRefreshDashboard}
              onOpenDocs={() => onNavigateLegal('/mcp')}
            />
          )}
          {activeTab === 'admin' && allowAdminAccess && (
            <AdminTab
              dashboard={dashboard}
              onRefreshDashboard={onRefreshDashboard}
            />
          )}
        </main>

        {/* Compact Mobile Bottom Tab Bar */}
        <nav
          aria-label="Navegação inferior"
          className="fixed bottom-0 left-0 right-0 z-40 grid h-[60px] grid-cols-7 items-center border-t border-[#E4DFEE] bg-white/95 pb-safe backdrop-blur-md lg:hidden"
        >
          {CLIENT_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex h-full flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors ${
                  active ? 'text-[#5B21B6]' : 'text-[#584E6E]'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.mobileLabel ?? item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
};
