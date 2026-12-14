import React, { useState, useEffect, useRef } from 'react';
import { 
  Stethoscope, 
  Sparkles, 
  LogOut, 
  Shield, 
  UserCheck, 
  ClipboardList, 
  Building2, 
  ChevronDown, 
  Check, 
  RotateCcw,
  KeyRound,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AdminUser, Tenant } from '../types';
import { getTenants, getActiveTenantId, setActiveTenant } from '../api/client';

interface NavbarProps {
  clinicName?: string;
  currentUser?: AdminUser | null;
  onLogout: () => void;
  onToggleSidebar?: () => void;
  isSidebarOpen?: boolean;
  isMobileSidebarOpen?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  clinicName = "Medical Clinic",
  currentUser,
  onLogout,
  onToggleSidebar,
  isSidebarOpen = true,
  isMobileSidebarOpen = false
}) => {
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<Tenant | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isLoadingTenants, setIsLoadingTenants] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Fetch tenants if user is Super Admin
  useEffect(() => {
    if (!isSuperAdmin) return;
    let isMounted = true;
    setIsLoadingTenants(true);

    getTenants({ page_size: 100 })
      .then((data) => {
        if (!isMounted) return;
        const tenantList = Array.isArray(data) ? data : (data as any).items || [];
        setTenants(tenantList);

        const currentActiveId = getActiveTenantId();
        if (currentActiveId) {
          const matched = tenantList.find((t: Tenant) => t.id === currentActiveId);
          if (matched) {
            setSelectedTenant(matched);
          }
        }
      })
      .catch((err) => {
        console.error('Failed to load tenants for Super Admin switcher:', err);
      })
      .finally(() => {
        if (isMounted) setIsLoadingTenants(false);
      });

    return () => {
      isMounted = false;
    };
  }, [isSuperAdmin]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelectTenant = (tenant: Tenant | null) => {
    setActiveTenant(tenant);
    setSelectedTenant(tenant);
    setDropdownOpen(false);
    // Reload to refresh all application queries with the new tenant context header
    window.location.reload();
  };

  const getRoleBadge = (role?: string) => {
    switch (role) {
      case 'SUPER_ADMIN':
        return {
          label: 'Super Admin',
          bg: 'bg-purple-100 text-purple-800 border-purple-200',
          icon: Shield,
        };
      case 'CLINIC_ADMIN':
        return {
          label: 'Clinic Admin',
          bg: 'bg-emerald-100 text-emerald-800 border-emerald-200',
          icon: UserCheck,
        };
      case 'RECEPTIONIST':
      default:
        return {
          label: 'Receptionist',
          bg: 'bg-sky-100 text-sky-800 border-sky-200',
          icon: ClipboardList,
        };
    }
  };

  const badge = getRoleBadge(currentUser?.role);
  const RoleIcon = badge.icon;

  // Active display name
  const displayClinicName = selectedTenant
    ? (selectedTenant.clinic_name || selectedTenant.name)
    : clinicName;

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30 px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2 shadow-xs">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="Toggle Left Sidebar"
            aria-label="Toggle Left Sidebar"
            className="p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition shrink-0"
          >
            <span className="md:hidden flex items-center">
              {isMobileSidebarOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </span>
            <span className="hidden md:flex items-center">
              {isSidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
            </span>
          </button>
        )}
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-brand-600 to-emerald-400 flex items-center justify-center text-white shadow-md shadow-brand-500/20 shrink-0">
          <Stethoscope className="w-4 h-4 sm:w-5 sm:h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center space-x-2">
            <h1 className="font-bold text-slate-900 tracking-tight text-sm sm:text-lg truncate max-w-[140px] sm:max-w-xs">
              {displayClinicName}
            </h1>
            <span className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 shrink-0">
              <Sparkles className="w-3 h-3 text-emerald-600" /> Assistant Active
            </span>
          </div>
          <p className="hidden sm:block text-xs text-slate-500 font-medium truncate">DPS Software Solutions &middot; Clinic Portal</p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
        {/* Super Admin Tenant Context Switcher Dropdown */}
        {isSuperAdmin && (
          <div className="relative" ref={dropdownRef}>
            <button
              onClick={() => setDropdownOpen(!dropdownOpen)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition shadow-xs ${
                selectedTenant
                  ? 'bg-purple-50 text-purple-800 border-purple-300 hover:bg-purple-100'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
              title="Switch Clinic Workspace"
            >
              <Building2 className={`w-3.5 h-3.5 ${selectedTenant ? 'text-purple-600' : 'text-slate-500'}`} />
              <div className="text-left flex items-center gap-1.5">
                <span className="text-[11px] text-slate-500 font-medium hidden sm:inline">Workspace:</span>
                <span className="font-bold max-w-[160px] truncate">
                  {selectedTenant ? (selectedTenant.clinic_name || selectedTenant.name) : 'All Clinics'}
                </span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>

            {dropdownOpen && (
              <div className="absolute right-0 mt-2 w-80 bg-white rounded-2xl shadow-2xl border border-slate-200 py-2 z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-purple-600" />
                    <span className="text-xs font-bold text-slate-800">Select Clinic Workspace</span>
                  </div>
                  {selectedTenant && (
                    <button
                      onClick={() => handleSelectTenant(null)}
                      className="text-[11px] text-purple-600 hover:text-purple-800 font-semibold flex items-center gap-1 hover:underline"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset
                    </button>
                  )}
                </div>

                <div className="max-h-72 overflow-y-auto py-1 divide-y divide-slate-50">
                  {/* Default / All Clinics Option */}
                  <button
                    onClick={() => handleSelectTenant(null)}
                    className={`w-full px-4 py-2.5 text-left text-xs flex items-center justify-between transition hover:bg-slate-50 ${
                      !selectedTenant ? 'bg-purple-50/60 font-bold text-purple-900' : 'text-slate-700'
                    }`}
                  >
                    <div>
                      <p className="font-semibold text-slate-800">Default Workspace</p>
                      <p className="text-[10px] text-slate-400">Primary active clinic</p>
                    </div>
                    {!selectedTenant && <Check className="w-4 h-4 text-purple-600" />}
                  </button>

                  {/* List of Tenants */}
                  {isLoadingTenants ? (
                    <div className="p-4 text-center text-xs text-slate-400">Loading clinics...</div>
                  ) : tenants.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">No clinics found.</div>
                  ) : (
                    tenants.map((t) => {
                      const isSelected = selectedTenant?.id === t.id;
                      return (
                        <button
                          key={t.id}
                          onClick={() => handleSelectTenant(t)}
                          className={`w-full px-4 py-2 text-left text-xs flex items-center justify-between transition hover:bg-slate-50 ${
                            isSelected ? 'bg-purple-50/60 text-purple-900 font-bold' : 'text-slate-700'
                          }`}
                        >
                          <div className="truncate pr-2">
                            <p className="font-semibold text-slate-800 truncate">{t.clinic_name || t.name}</p>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              {t.owner_name && (
                                <span className="text-[10px] text-slate-500 truncate">{t.owner_name}</span>
                              )}
                              <span className={`text-[9px] px-1.5 py-0.2 rounded-full font-bold ${
                                t.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                              }`}>
                                {t.status}
                              </span>
                            </div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 text-purple-600 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="px-4 py-2 border-t border-slate-100 bg-slate-50 rounded-b-2xl">
                  <p className="text-[10px] text-slate-500 leading-tight">
                    Changes apply to the selected clinic workspace.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Clinic Subscription Plan Pill */}
        {currentUser && currentUser.role !== 'SUPER_ADMIN' && currentUser.subscription && (
          <div
            className={`hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
              currentUser.subscription.days_remaining !== null &&
              currentUser.subscription.days_remaining !== undefined &&
              currentUser.subscription.days_remaining <= 7
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            <span>Plan: {currentUser.subscription.plan}</span>
            {currentUser.subscription.days_remaining !== null &&
              currentUser.subscription.days_remaining !== undefined && (
                <span>&middot; {currentUser.subscription.days_remaining}d left</span>
              )}
          </div>
        )}

        {/* Role Badge */}
        {currentUser && (
          <div className={`hidden md:flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${badge.bg}`}>
            <RoleIcon className="w-3.5 h-3.5" />
            <span>{badge.label}</span>
          </div>
        )}

        {/* User Profile info */}
        {currentUser && (
          <div className="flex items-center space-x-3 pl-2 border-l border-slate-200">
            <div className="w-8 h-8 rounded-full bg-brand-100 text-brand-800 font-bold flex items-center justify-center text-xs">
              {currentUser.full_name.charAt(0)}
            </div>
            <div className="text-left hidden sm:block">
              <p className="text-xs font-bold text-slate-800 leading-tight">{currentUser.full_name}</p>
              <p className="text-[10px] text-slate-400">@{currentUser.username}</p>
            </div>
          </div>
        )}

        {/* Change Password */}
        {currentUser && (
          <Link
            to="/change-password"
            title="Change Password"
            className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-xl transition flex items-center gap-1.5 text-xs font-semibold"
          >
            <KeyRound className="w-4 h-4" />
            <span className="hidden xl:inline">Password</span>
          </Link>
        )}

        {/* Logout / Switch Role */}
        <button
          onClick={onLogout}
          title="Sign Out"
          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition flex items-center gap-1.5 text-xs font-semibold"
        >
          <LogOut className="w-4 h-4" />
          <span className="hidden lg:inline">Sign Out</span>
        </button>
      </div>
    </header>
  );
};
