import React, { useState, useEffect, useRef } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { Navbar } from './Navbar';
import { Sidebar } from './Sidebar';
import { getStoredUser, logoutApi, getMe } from '../api/client';
import { AdminUser, AppContextType } from '../types';

export const MainLayout: React.FC = () => {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<AdminUser | null>(() => getStoredUser());
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('siddhi_sidebar_open');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const authCheckedRef = useRef(false);

  const handleToggleSidebar = () => {
    if (window.innerWidth < 768) {
      setMobileSidebarOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => {
        const next = !prev;
        try {
          localStorage.setItem('siddhi_sidebar_open', String(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
    }
  };

  // Verify authentication token once on mount
  useEffect(() => {
    const stored = getStoredUser();
    if (!stored) {
      navigate('/login', { replace: true });
      return;
    }

    if (authCheckedRef.current) return;
    authCheckedRef.current = true;

    getMe()
      .then((freshUser) => {
        setCurrentUser(freshUser);
        localStorage.setItem('siddhi_user', JSON.stringify(freshUser));
      })
      .catch(() => {
        logoutApi();
        setCurrentUser(null);
        navigate('/login', { replace: true });
      });
  }, [navigate]);

  const handleLogout = () => {
    logoutApi();
    setCurrentUser(null);
    navigate('/login', { replace: true });
  };

  const contextValue: AppContextType = {
    currentUser,
    userRole: currentUser?.role || 'RECEPTIONIST',
    handleLogout
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <Navbar
        currentUser={currentUser}
        onLogout={handleLogout}
        onToggleSidebar={handleToggleSidebar}
        isSidebarOpen={desktopSidebarOpen}
        isMobileSidebarOpen={mobileSidebarOpen}
      />

      <div className="flex-1 flex flex-row relative min-w-0">
        <Sidebar
          currentUser={currentUser}
          userRole={currentUser?.role}
          isDesktopOpen={desktopSidebarOpen}
          isMobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />

        <main className="flex-1 min-w-0 p-3 sm:p-4 lg:p-5 w-full">
          <Outlet context={contextValue} />
        </main>
      </div>
    </div>
  );
};
