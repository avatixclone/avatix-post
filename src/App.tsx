import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { OperationType, handleFirestoreError } from './lib/firestoreErrors';
import type { DashboardSnapshot, Plan } from './types';
import { apiRequest, getAuthToken, setAuthToken, setFirebaseTokenProvider } from './lib/api';
import { AuthModal } from './components/AuthModal';
import { OfflineBanner } from './components/BrandMark';
import { LandingPage } from './components/LandingPage';
import { LegalPage, type LegalPageType } from './components/LegalPage';
import { McpDocsPage } from './components/McpDocsPage';
import { Workspace, type WorkspaceTabId } from './components/Workspace';

setFirebaseTokenProvider(() =>
  auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(null),
);

type RouteView = 'home' | LegalPageType | 'mcp';

function readRouteFromPath(): RouteView {
  const path = window.location.pathname.toLowerCase();
  if (path.startsWith('/privacidade')) return 'privacidade';
  if (path.startsWith('/termos')) return 'termos';
  if (path.startsWith('/exclusao-de-dados')) return 'exclusao-de-dados';
  if (path === '/mcp' || path.startsWith('/mcp/')) return 'mcp';
  return 'home';
}

export default function App() {
  const [route, setRoute] = useState<RouteView>(() => readRouteFromPath());
  const [plans, setPlans] = useState<Plan[]>([]);
  const [dashboard, setDashboard] = useState<DashboardSnapshot | null>(null);
  const [authModal, setAuthModal] = useState<'login' | 'register' | null>(null);
  const [booting, setBooting] = useState(true);

  const navigate = (nextPath: '/' | '/privacidade' | '/termos' | '/exclusao-de-dados' | '/mcp') => {
    window.history.pushState({}, '', nextPath);
    setRoute(
      nextPath === '/privacidade'
        ? 'privacidade'
        : nextPath === '/termos'
          ? 'termos'
          : nextPath === '/exclusao-de-dados'
            ? 'exclusao-de-dados'
            : nextPath === '/mcp'
              ? 'mcp'
              : 'home',
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const refreshDashboard = useCallback(async () => {
    const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
    setDashboard(snap);
    setPlans(snap.plans);
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(readRouteFromPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    let active = true;
    let initialResolved = false;

    const loadPublicPlans = async () => {
      try {
        const pub = await apiRequest<{ plans: Plan[] }>('/api/public/plans');
        if (active) setPlans(pub.plans);
      } catch {
        // ignore public plans error
      }
    };
    void loadPublicPlans();

    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      void (async () => {
        if (!active) return;
        if (fbUser) {
          try {
            const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
            if (!active) return;
            setDashboard(snap);
            setPlans(snap.plans);

            try {
              await getDoc(doc(db, 'users', fbUser.uid));
            } catch (fsErr: unknown) {
              const code =
                typeof fsErr === 'object' && fsErr !== null && 'code' in fsErr
                  ? String((fsErr as { code?: unknown }).code || '')
                  : '';
              if (code === 'permission-denied') {
                handleFirestoreError(fsErr, OperationType.GET, `users/${fbUser.uid}`);
              }
            }
          } catch {
            // ignore transient dashboard load failure until retry
          } finally {
            initialResolved = true;
            if (active) setBooting(false);
          }
          return;
        }

        if (!initialResolved || getAuthToken()) {
          try {
            const snap = await apiRequest<DashboardSnapshot>('/api/dashboard');
            if (active) {
              setDashboard(snap);
              setPlans(snap.plans);
            }
          } catch {
            if (active && initialResolved) {
              setDashboard(null);
            }
          } finally {
            initialResolved = true;
            if (active) setBooting(false);
          }
        } else {
          setDashboard(null);
          setBooting(false);
        }
      })();
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setDashboard(null);
    navigate('/');
    try {
      const pub = await apiRequest<{ plans: Plan[] }>('/api/public/plans');
      setPlans(pub.plans);
    } catch {
      // ignore
    }
  };

  const isExplicitAdminPath = window.location.pathname.toLowerCase().startsWith('/admin');
  const initialTab: WorkspaceTabId =
    isExplicitAdminPath && dashboard?.user.role === 'admin' ? 'admin' : 'upload';

  if (route === 'mcp') {
    return (
      <>
        <McpDocsPage
          onBack={() => navigate('/')}
          onOpenAuth={dashboard ? undefined : (mode) => {
            navigate('/');
            setAuthModal(mode);
          }}
          onNavigate={(p) => navigate(p)}
        />
        <OfflineBanner />
      </>
    );
  }

  if (route === 'privacidade' || route === 'termos' || route === 'exclusao-de-dados') {
    return (
      <>
        <LegalPage
          type={route}
          onBack={() => navigate('/')}
          onNavigate={(p) => navigate(p)}
        />
        <OfflineBanner />
      </>
    );
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAFA] text-[#5B21B6]">
        <p className="font-display text-lg font-bold">Carregando Avatix Post...</p>
      </div>
    );
  }

  if (dashboard) {
    return (
      <>
        <Workspace
          dashboard={dashboard}
          initialTab={initialTab}
          allowAdminAccess={dashboard.user.role === 'admin' || isExplicitAdminPath}
          onUpdate={(snap) => {
            setDashboard(snap);
            setPlans(snap.plans);
          }}
          onRefreshDashboard={refreshDashboard}
          onLogout={handleLogout}
          onNavigateLegal={(p) => navigate(p)}
        />
        <OfflineBanner />
      </>
    );
  }

  return (
    <>
      <LandingPage
        plans={plans}
        onOpenAuth={(mode) => setAuthModal(mode)}
        onNavigateLegal={(p) => navigate(p)}
      />
      {authModal && (
        <AuthModal
          mode={authModal}
          onClose={() => setAuthModal(null)}
          onModeChange={(next) => setAuthModal(next)}
          onSuccess={(snap) => {
            setDashboard(snap);
            setPlans(snap.plans);
            setAuthModal(null);
          }}
          onNavigateLegal={(p) => navigate(p)}
        />
      )}
      <OfflineBanner />
    </>
  );
}
